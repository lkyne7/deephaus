"use client";

import type { ReactNode } from "react";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import type { AdminUser } from "@/lib/admin/client";
import { makeInitials } from "@/lib/user/display-name";

export type AdminTab = "users" | "decks" | "feedback" | "ideas" | "log";

const TABS: Array<{ key: AdminTab; label: string }> = [
  { key: "users", label: "Users" },
  { key: "decks", label: "Community decks" },
  { key: "feedback", label: "Feedback" },
  { key: "ideas", label: "Ideas" },
  { key: "log", label: "Log" },
];

export function isAdminTab(value: unknown): value is AdminTab {
  return TABS.some((tab) => tab.key === value);
}

/** The page title with the section switch beside it, the same on all of them. */
export function AdminHead({ tab, onTab }: { tab: AdminTab; onTab: (tab: AdminTab) => void }) {
  return (
    <div className="dh-bench-head">
      <h1 className="dh-title">Admin</h1>
      <div className="dh-seg" role="group" aria-label="Admin sections">
        {TABS.map(({ key, label }) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => onTab(key)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AdminListSkeleton({ label, avatar = false }: { label: string; avatar?: boolean }) {
  return (
    <div aria-busy aria-label={label}>
      {Array.from({ length: 8 }, (_, row) => (
        <div key={row} className="dh-bench-row dh-bench-row--skeleton">
          {avatar ? <SkeletonBar width={32} height={32} radius={999} /> : null}
          <div className="dh-bench-row__body">
            <SkeletonBar width={`${38 - (row % 3) * 6}%`} height={14} />
            <SkeletonBar width={`${56 - (row % 2) * 10}%`} height={11} style={{ marginTop: 8 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function AdminAvatar({
  user,
  large = false,
}: {
  user: { full_name: string | null; email: string | null; avatar_url: string | null };
  large?: boolean;
}) {
  const className = `dh-admin-avatar${large ? " dh-admin-avatar--lg" : ""}`;
  if (user.avatar_url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className={className} src={user.avatar_url} alt="" referrerPolicy="no-referrer" />;
  }
  return (
    <span className={className} aria-hidden>
      {makeInitials(user.full_name ?? "", user.email ?? "")}
    </span>
  );
}

/** A labelled block in the side panel. */
export function PanelSection({ label, aside, children }: { label: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3 className="dh-section-label dh-community-panel__label">
        {label}
        {aside ? (
          <>
            <span className="dh-spacer" />
            {aside}
          </>
        ) : null}
      </h3>
      {children}
    </section>
  );
}

/** Label and value rows. A row whose value is null is left out. */
export function Facts({ rows }: { rows: Array<[label: string, value: ReactNode]> }) {
  return (
    <dl className="dh-admin-facts">
      {rows
        .filter(([, value]) => value != null && value !== "")
        .map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export function isBeingDeleted(user: AdminUser): boolean {
  return user.deletion_status === "pending" || user.deletion_status === "processing";
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

export function fullDate(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** "just now", "5 minutes ago", "3 days ago", then the date. */
export function agoLabel(iso: string | null, now = Date.now()): string {
  if (!iso) return "Never";
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  const ago = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return ago(minutes, "minute");
  if (minutes < 24 * 60) return ago(Math.floor(minutes / 60), "hour");
  if (minutes < 30 * 24 * 60) return ago(Math.floor(minutes / (24 * 60)), "day");
  return fullDate(iso);
}

export const PLAN_NAMES: Record<string, string> = { basic: "Basic", plus: "Plus", pro: "Pro" };

export const VISIBILITY_LABELS: Record<string, string> = {
  public: "Public",
  unlisted: "Unlisted",
  university: "University",
  private: "Private",
};
