"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { AnimatedModal } from "@/components/motion/animated-modal";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import {
  deckLink,
  fetchJson,
  inviteMember,
  removeMember,
  resetLink,
  sharingKeys,
  updateShareSettings,
  type Member,
  type ShareSettings,
  type Visibility,
} from "@/lib/community/shared-client";
import { UNIVERSITY_REQUIRED_MESSAGE } from "@/lib/community/types";
import { settingsPath } from "@/lib/settings/tabs";
import "./shared-deck.css";

const INVITE_ROLE_OPTIONS = [
  { value: "maintainer", label: "Maintainer" },
  { value: "learner", label: "Learner" },
];

const ACCESS: Array<{ value: Visibility; label: string; hint: string }> = [
  { value: "public", label: "Public in Community", hint: "Anyone can find it, add it and suggest changes" },
  { value: "unlisted", label: "Anyone with the link", hint: "Not listed in Community" },
  { value: "university", label: "Your university", hint: "People with a verified email from your university" },
  { value: "private", label: "Only people invited", hint: "For a class, a study group or a tutor's students" },
];

/**
 * Share a deck: invite people with a role, choose who can find it, copy its
 * link. The owner changes who can find it; maintainers invite and copy.
 */
export function ShareDialog({
  publicationId,
  title,
  role,
  members,
  onClose,
  onChanged,
}: {
  publicationId: string;
  title: string;
  role: "owner" | "maintainer" | "learner" | null;
  members: Member[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const maintainer = role === "owner" || role === "maintainer";
  const { data: settings, mutate } = useSWR<ShareSettings>(sharingKeys.settings(publicationId), fetchJson);
  const [username, setUsername] = useState("");
  const [inviteRole, setInviteRole] = useState<"maintainer" | "learner">("maintainer");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [copied, setCopied] = useState(false);

  const run = async (work: () => Promise<string | void>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await work();
      if (text) setMessage({ text, error: false });
      onChanged();
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : "Something went wrong", error: true });
    } finally {
      setBusy(false);
    }
  };

  const invite = () =>
    run(async () => {
      const invited = await inviteMember(publicationId, username.trim(), inviteRole);
      setUsername("");
      return `Invited @${invited.username}. They'll see it in their inbox.`;
    });

  const setVisibility = (visibility: Visibility) =>
    run(async () => {
      await mutate(await updateShareSettings(publicationId, { visibility }), { revalidate: false });
    });

  const setReview = (requireReview: boolean) =>
    run(async () => {
      await mutate(await updateShareSettings(publicationId, { require_review: requireReview }), { revalidate: false });
    });

  const copy = async () => {
    if (!settings) return;
    await navigator.clipboard.writeText(deckLink(publicationId, settings)).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const people = members.filter((m) => maintainer || (m.status === "active" && m.role !== "learner"));

  return (
    <AnimatedModal title={`Share "${title}"`} onClose={busy ? () => undefined : onClose} maxWidth={600} closeOnEscape>
      <div className="dh-sd-dialog" style={{ gap: 18 }}>
        {maintainer ? (
          <div style={{ display: "flex", gap: 8 }}>
            <input
              className="dh-sd-input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && username.trim()) void invite();
              }}
              placeholder="Add people by username"
              aria-label="Username"
              maxLength={60}
            />
            <UntitledMenuSelect
              className="dh-sd-menu-select"
              value={inviteRole}
              options={INVITE_ROLE_OPTIONS}
              onChange={(value) => setInviteRole(value as "maintainer" | "learner")}
              aria-label="Role"
              align="end"
              menuWidth={200}
            />
            <button type="button" className="btn btn-primary" disabled={busy || !username.trim()} onClick={invite}>
              Invite
            </button>
          </div>
        ) : null}

        <section aria-label="People" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span className="dh-sd-h2" style={{ fontSize: 13.5, marginBottom: 4 }}>
            People with a role
          </span>
          {people.map((member) => (
            <div key={member.user_id} className="dh-sd-person" style={{ minHeight: 40 }}>
              <span className="dh-sd-avatar" aria-hidden>
                {(member.username ?? "?").slice(0, 2)}
              </span>
              <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                <span className="dh-sd-muted" style={{ color: "var(--fg-primary)" }}>
                  {member.username ? `@${member.username}` : "Someone"}
                </span>
                {member.status === "invited" ? <span className="dh-sd-quiet">Invited, not joined yet</span> : null}
              </span>
              <span className="dh-sd-quiet">
                {member.role === "owner" ? "Owner" : member.role === "maintainer" ? "Maintainer" : "Learner"}
              </span>
              {role === "owner" && member.role !== "owner" ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => run(async () => void (await removeMember(publicationId, member.user_id)))}
                  aria-label={`Remove ${member.username ?? "them"}`}
                >
                  <i className="ri-close-line" aria-hidden />
                </button>
              ) : null}
            </div>
          ))}
          <p className="dh-sd-quiet" style={{ marginTop: 4 }}>
            Maintainers edit, review suggestions and publish. Learners study and suggest.
          </p>
        </section>

        <fieldset style={{ margin: 0, padding: 0, border: 0, display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
          <legend className="dh-sd-h2" style={{ fontSize: 13.5, marginBottom: 8, padding: 0 }}>
            Who can find and add it
          </legend>
          {ACCESS.map((option) => {
            const on = settings?.visibility === option.value;
            return (
              <label
                key={option.value}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  padding: "10px 12px",
                  borderRadius: 12,
                  border: `1px solid ${on ? "var(--border-primary)" : "var(--border-secondary)"}`,
                  background: on ? "var(--bg-surface-2)" : "transparent",
                  cursor: role === "owner" ? "pointer" : "default",
                }}
              >
                <input
                  type="radio"
                  name="visibility"
                  checked={on}
                  disabled={role !== "owner" || busy}
                  onChange={() => setVisibility(option.value)}
                  style={{ marginTop: 3, accentColor: "var(--action-primary-bg)" }}
                />
                <span style={{ display: "flex", flexDirection: "column" }}>
                  <span className="dh-sd-muted" style={{ color: "var(--fg-primary)", fontWeight: 500 }}>
                    {option.label}
                  </span>
                  <span className="dh-sd-quiet">
                    {option.value === "university" && settings?.university_domain ? settings.university_domain : option.hint}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>

        {role === "owner" ? (
          <div style={{ display: "flex", alignItems: "center", gap: 12, paddingTop: 12, borderTop: "1px solid var(--border-secondary)" }}>
            <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
              <span className="dh-sd-muted" style={{ color: "var(--fg-primary)", fontWeight: 500 }}>
                Maintainers&apos; changes need a second maintainer
              </span>
              <span className="dh-sd-quiet">
                {settings?.require_review ? "On: a maintainer's own changes wait for review" : "Off: maintainers publish their own changes directly"}
              </span>
            </span>
            <button
              type="button"
              role="switch"
              className="dh-toggle"
              aria-checked={Boolean(settings?.require_review)}
              aria-label="Maintainers' changes need a second maintainer"
              disabled={busy || !settings}
              onClick={() => setReview(!settings?.require_review)}
            />
          </div>
        ) : null}

        {message ? (
          <p className={message.error ? "dh-sd-error" : "dh-sd-muted"} role={message.error ? "alert" : "status"}>
            {message.text}
            {message.text === UNIVERSITY_REQUIRED_MESSAGE ? (
              <>
                {" "}
                <Link href={settingsPath("university")}>Verify now</Link>
              </>
            ) : null}
          </p>
        ) : null}
      </div>
      <div className="dh-sd-foot" style={{ marginTop: 12 }}>
        <button type="button" className="btn btn-secondary" onClick={copy} disabled={!settings}>
          <i className={copied ? "ri-check-line" : "ri-links-line"} aria-hidden />
          {copied ? "Copied" : "Copy link"}
        </button>
        {maintainer && settings?.visibility === "unlisted" ? (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const { link_token } = await resetLink(publicationId);
                await mutate({ ...settings, link_token }, { revalidate: false });
                return "Made a new link. The old one no longer works.";
              })
            }
          >
            New link
          </button>
        ) : null}
        <span className="dh-sd-quiet" />
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </AnimatedModal>
  );
}
