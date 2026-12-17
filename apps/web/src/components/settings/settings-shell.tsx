"use client";

import "./settings.css";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_REVIEW_ORDER,
  parsePartialReviewOrder,
  type EasyDays,
  type ReviewOrderSettings,
} from "@deephaus/shared";
import { getLocalStudySettings } from "@deephaus/local-db";
import { useOfflineLibrary } from "@/components/offline-library";
import { ensurePowerSyncAccountReady, getPowerSync, offlineEnabled } from "@/lib/offline/db";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { SETTINGS_GROUPS, SETTINGS_TAB_LABELS, settingsPath } from "@/lib/settings/tabs";

export type SettingsProfile = {
  user_id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  university_name: string | null;
  university_domain: string | null;
  university_email: string | null;
  university_email_verified_at: string | null;
};

export type SettingsStudyData = {
  easyDays?: EasyDays;
  desiredRetention: number;
  newCardsPerDay: number;
  dayStartHour: number;
  reviewOrder: ReviewOrderSettings;
  lastOptimizedAt: string | null;
  fsrsLogCount: number;
  usableItems: number;
  optimizerMinLogs: number;
};

type SettingsData = {
  profile: SettingsProfile | null;
  setProfile: (profile: SettingsProfile) => void;
  study: SettingsStudyData | null;
  patchStudy: (patch: Partial<SettingsStudyData>) => void;
  /** Null until hydrated: the offline library only exists in the browser. */
  offlineAvailable: boolean | null;
};

const SettingsDataContext = createContext<SettingsData | null>(null);

export function useSettingsData(): SettingsData {
  const ctx = useContext(SettingsDataContext);
  if (!ctx) throw new Error("SettingsShell required");
  return ctx;
}

/** Owns the profile and study data so switching tabs doesn't refetch them. */
export function SettingsShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const offlineLibrary = useOfflineLibrary();

  const [profile, setProfile] = useState<SettingsProfile | null>(null);
  const [study, setStudy] = useState<SettingsStudyData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The load failed for want of a connection; it runs again on reconnect. */
  const [waitingForConnection, setWaitingForConnection] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => setHydrated(true), []);

  const offlineAvailable = hydrated ? Boolean(offlineLibrary) : null;

  const loadData = useCallback(async () => {
    setLoadError(null);
    setWaitingForConnection(false);
    try {
      const [profileRes, studyRes] = await Promise.all([
        fetch("/api/profile", { credentials: "include" }),
        fetch("/api/fsrs/settings", { credentials: "include" }),
      ]);
      if (!profileRes.ok) throw new Error("Could not load your profile");
      if (!studyRes.ok) throw new Error("Could not load study settings");
      const profileBody = (await profileRes.json()) as SettingsProfile;
      const studyBody = (await studyRes.json()) as SettingsStudyData;
      setProfile(profileBody);
      setStudy({
        easyDays: studyBody.easyDays,
        desiredRetention: studyBody.desiredRetention,
        newCardsPerDay: studyBody.newCardsPerDay,
        dayStartHour: studyBody.dayStartHour,
        reviewOrder: { ...DEFAULT_REVIEW_ORDER, ...parsePartialReviewOrder(studyBody.reviewOrder) },
        lastOptimizedAt: studyBody.lastOptimizedAt ?? null,
        fsrsLogCount: studyBody.fsrsLogCount ?? 0,
        usableItems: studyBody.usableItems ?? 0,
        optimizerMinLogs: studyBody.optimizerMinLogs ?? 100,
      });
    } catch (error) {
      if (navigator.onLine) {
        setLoadError(error instanceof Error ? error.message : "Could not load settings");
        return;
      }
      // Offline is not a failure: say so, and show the study defaults this
      // device already holds rather than a raw "Failed to fetch" over fields
      // that never finish loading.
      setWaitingForConnection(true);
      if (!offlineEnabled) return;
      try {
        if (!(await ensurePowerSyncAccountReady())) return;
        const saved = await getLocalStudySettings(getPowerSync());
        setStudy(
          (current) =>
            current ?? {
              easyDays: saved.easy_days,
              desiredRetention: saved.desired_retention,
              newCardsPerDay: saved.new_cards_per_day,
              dayStartHour: saved.day_start_hour,
              reviewOrder: saved.review_order,
              lastOptimizedAt: null,
              fsrsLogCount: 0,
              usableItems: 0,
              optimizerMinLogs: 100,
            },
        );
      } catch {
        // The replica is not ready either; the notice stands on its own.
      }
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!waitingForConnection) return;
    const reload = () => void loadData();
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, [waitingForConnection, loadData]);

  const data = useMemo(
    () => ({
      profile,
      setProfile,
      study,
      patchStudy: (patch: Partial<SettingsStudyData>) =>
        setStudy((current) => (current ? { ...current, ...patch } : current)),
      offlineAvailable,
    }),
    [profile, study, offlineAvailable],
  );

  const groups = SETTINGS_GROUPS.map((group) => ({
    ...group,
    tabs: group.tabs.filter((tab) => tab !== "downloads" || offlineAvailable),
  }));

  return (
    <SettingsDataContext.Provider value={data}>
      <div className="dhs-page">
        <div className="dhs-rail">
          <h1 className="dh-title">Settings</h1>
          <nav className="dhs-nav" aria-label="Settings sections">
            {groups.map((group) => (
              <div key={group.label} className="dhs-nav__group" role="group" aria-label={group.label}>
                <div className="dhs-nav__heading" aria-hidden="true">
                  {group.label}
                </div>
                {group.tabs.map((tab) => {
                  const href = settingsPath(tab);
                  return (
                    <Link key={tab} href={href} aria-current={pathname === href ? "page" : undefined}>
                      {SETTINGS_TAB_LABELS[tab]}
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>
        <div className="dhs-content">
          {loadError ? (
            <div className="dhs-banner dhs-banner--error" role="alert">
              <span>{loadError}</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadData()}>
                Retry
              </button>
            </div>
          ) : null}
          {waitingForConnection ? (
            <div className="dhs-banner" role="status">
              <span>You&apos;re offline. Settings can be changed once you reconnect.</span>
            </div>
          ) : null}
          {children}
        </div>
      </div>
    </SettingsDataContext.Provider>
  );
}

export function SettingsLoadingState({ label }: { label: string }) {
  return (
    <div className="dhs-loading" role="status" aria-label={label}>
      <SkeletonBar width="36%" height={14} />
      <SkeletonBar height={40} radius={10} />
      <SkeletonBar height={40} radius={10} />
    </div>
  );
}
