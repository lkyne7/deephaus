"use client";

import { feedbackUpdateTitle } from "@deephaus/shared";
import Link from "next/link";
import { useMemo, useState } from "react";
import useSWR, { mutate as mutateGlobal } from "swr";
import { CardChange } from "@/components/shared-deck/card-change";
import { shortReviewedDate } from "@/lib/decks/deck-list";
import {
  answerInvitation,
  fetchJson,
  markNotificationsRead,
  sharedKeys,
  type InboxEntry,
  type Suggestion,
} from "@/lib/community/shared-client";
import "@/components/workbench/workbench.css";
import "@/components/shared-deck/shared-deck.css";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "yours", label: "Your suggestions", kinds: ["suggestion_accepted", "suggestion_rejected", "changes_requested"] },
  { key: "review", label: "To review", kinds: ["suggestion_received"] },
  { key: "mentions", label: "Mentions", kinds: ["mention", "discussion_reply"] },
  { key: "updates", label: "Deck updates", kinds: ["deck_updated"] },
  { key: "feedback", label: "Feedback", kinds: ["feedback_update"] },
  { key: "invites", label: "Invites", kinds: ["member_invited", "member_joined"] },
] as const;

type FilterKey = (typeof FILTERS)[number]["key"];

function who(entry: InboxEntry) {
  return entry.actor ? `@${entry.actor}` : "Someone";
}

/** One line saying what happened. */
export function inboxTitle(entry: InboxEntry): string {
  switch (entry.kind) {
    case "suggestion_received":
      return entry.data.resubmitted ? `${who(entry)} sent a suggestion again` : `${who(entry)} suggested a change`;
    case "suggestion_accepted":
      return "Your suggestion was accepted";
    case "suggestion_rejected":
      return "Your suggestion wasn't accepted";
    case "changes_requested":
      return `${who(entry)} asked for changes on your suggestion`;
    case "deck_updated":
      return entry.data.fixed_flag ? "A card you flagged was fixed" : `${entry.deck_title ?? "A deck"} was updated`;
    case "member_invited":
      return entry.data.role === "learner"
        ? `${who(entry)} invited you to a deck`
        : `${who(entry)} invited you to maintain a deck`;
    case "member_joined":
      return entry.data.role === "learner" ? `${who(entry)} joined the deck` : `${who(entry)} joined as a maintainer`;
    case "mention":
      return `${who(entry)} mentioned you`;
    case "feedback_update":
      return feedbackUpdateTitle(entry.data);
    default:
      return entry.data.new_thread ? `${who(entry)} started a discussion` : `${who(entry)} replied`;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** The second line: what it's about, and where. */
function inboxLine(entry: InboxEntry): string {
  const deck = entry.deck_title ?? "";
  const what =
    (entry.kind === "feedback_update" ? text(entry.data.excerpt) : null) ??
    text(entry.data.title) ?? text(entry.data.question) ?? entry.suggestion?.note ?? entry.suggestion?.first;
  return [what ? `"${what}"` : null, deck].filter(Boolean).join(" · ");
}

function dayLabel(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  return date.toDateString() === today.toDateString() ? "Today" : "Earlier";
}

/** Where an entry leads: the suggestion on its deck's page, or the deck. */
function entryHref(entry: InboxEntry): string | null {
  if (entry.kind === "feedback_update") {
    const item = text(entry.data.feedback_id);
    const idea = text(entry.data.idea_id);
    if (item) return `/feedback?item=${encodeURIComponent(item)}`;
    return idea ? `/feedback?idea=${encodeURIComponent(idea)}` : "/feedback";
  }
  if (!entry.publication_id) return null;
  if (entry.kind === "suggestion_received") return `/shared/${entry.publication_id}?tab=suggestions`;
  if (entry.suggestion_id) return `/shared/${entry.publication_id}?tab=suggestions`;
  if (entry.kind === "deck_updated") return `/shared/${entry.publication_id}?tab=history`;
  const thread = text(entry.data.thread_id);
  if (thread) return `/shared/${entry.publication_id}?tab=discussions&thread=${encodeURIComponent(thread)}`;
  return `/shared/${entry.publication_id}`;
}

export function InboxView() {
  const { data, mutate } = useSWR<{ items: InboxEntry[]; unread: number }>(sharedKeys.inbox, fetchJson);
  const items = useMemo(() => data?.items ?? [], [data]);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const visible = items.filter((entry) => {
    if (filter === "all") return true;
    if (filter === "unread") return !entry.read_at;
    const option = FILTERS.find((f) => f.key === filter);
    return option && "kinds" in option ? (option.kinds as readonly string[]).includes(entry.kind) : true;
  });
  const selected = visible.find((entry) => entry.id === selectedId) ?? visible[0] ?? null;

  const refresh = () => {
    void mutate();
    void mutateGlobal(sharedKeys.unread);
  };

  const open = async (entry: InboxEntry) => {
    setSelectedId(entry.id);
    if (!entry.read_at) {
      await markNotificationsRead([entry.id]).catch(() => undefined);
      refresh();
    }
  };

  const groups: Array<{ day: string; entries: InboxEntry[] }> = [];
  for (const entry of visible) {
    const day = dayLabel(entry.created_at);
    const last = groups[groups.length - 1];
    if (last?.day === day) last.entries.push(entry);
    else groups.push({ day, entries: [entry] });
  }

  return (
    <div className="dh-bench">
      <section className="dh-bench-main" aria-label="Inbox">
        <div className="dh-bench-top">
          <div className="dh-bench-head">
            <h1 className="dh-title">Inbox</h1>
            {data && data.unread > 0 ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={async () => {
                  await markNotificationsRead("all");
                  refresh();
                }}
              >
                Mark all read
              </button>
            ) : null}
          </div>
          <div className="dh-bench-filters">
            {FILTERS.map((option) => (
              <button
                key={option.key}
                type="button"
                className="dh-filter"
                aria-pressed={filter === option.key}
                onClick={() => {
                  setFilter(option.key);
                  setSelectedId(null);
                }}
              >
                {option.label}
                {option.key === "unread" && data?.unread ? ` · ${data.unread}` : ""}
              </button>
            ))}
          </div>
        </div>
        <div className="dh-bench-list" role="listbox" aria-label="Notifications">
          {data && visible.length === 0 ? (
            <div className="dh-empty">
              <h2>{items.length === 0 ? "Nothing here yet" : "Nothing in this view"}</h2>
              <p>Suggestions and invitations for shared decks, and replies to your feedback, arrive here.</p>
            </div>
          ) : null}
          {groups.map((group) => (
            <div key={group.day}>
              <div className="dh-sd-day">{group.day}</div>
              {group.entries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="option"
                  aria-selected={selected?.id === entry.id}
                  className={`dh-sd-row${entry.read_at ? " dh-sd-row--read" : ""}`}
                  onClick={() => open(entry)}
                >
                  <span className={`dh-sd-dot${entry.read_at ? " dh-sd-dot--off" : ""}`} aria-label={entry.read_at ? undefined : "Unread"} />
                  <span className="dh-sd-avatar" aria-hidden>
                    {entry.kind === "feedback_update" ? "D" : (entry.actor ?? "·").slice(0, 2)}
                  </span>
                  <span className="dh-sd-row__body">
                    <span className="dh-sd-row__title">{inboxTitle(entry)}</span>
                    <span className="dh-sd-row__line">{inboxLine(entry)}</span>
                    <span className="dh-sd-row__meta">{shortReviewedDate(entry.created_at)}</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </section>
      <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected notification">
        {selected ? (
          <InboxPanel key={selected.id} entry={selected} onChanged={refresh} />
        ) : (
          <div className="dh-bench-panel__empty">Nothing selected.</div>
        )}
      </aside>
    </div>
  );
}

function InboxPanel({ entry, onChanged }: { entry: InboxEntry; onChanged: () => void }) {
  const href = entryHref(entry);
  const wantsSuggestion = !!entry.suggestion_id && !!entry.publication_id;
  const { data } = useSWR<{ suggestions: Suggestion[] }>(
    wantsSuggestion ? sharedKeys.suggestions(entry.publication_id!, "all", entry.kind !== "suggestion_received") : null,
    fetchJson,
  );
  const suggestion = data?.suggestions.find((s) => s.id === entry.suggestion_id) ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An invitation is answered once. After that Accept and Decline have nothing to act on.
  const [answered, setAnswered] = useState<"accepted" | "declined" | null>(null);
  const invitationOpen = entry.kind === "member_invited" && entry.invitation_open !== false && !answered;

  const answer = async (accept: boolean) => {
    if (!entry.publication_id) return;
    setBusy(true);
    setError(null);
    try {
      await answerInvitation(entry.publication_id, accept);
      setAnswered(accept ? "accepted" : "declined");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not answer");
    } finally {
      setBusy(false);
    }
  };

  // On a feedback item the excerpt is what this person wrote, not an answer to it.
  const feedback = entry.kind === "feedback_update";
  const note =
    text(entry.data.note) ?? (feedback ? null : text(entry.data.excerpt)) ?? suggestion?.resolution_note ?? null;
  const question = entry.data.fixed_flag ? text(entry.data.question) : null;

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <span style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
          <b className="dh-bench-panel__title">{inboxTitle(entry)}</b>
          {entry.deck_title ? <span className="dh-sd-quiet">{entry.deck_title}</span> : null}
        </span>
      </div>
      <div className="dh-panel__body" style={{ display: "flex", flexDirection: "column", gap: 14, overflow: "auto" }}>
        {note ? (
          <div className="dh-sd-note">
            <span className="dh-sd-avatar" aria-hidden>
              {feedback ? "D" : (entry.actor ?? "·").slice(0, 2)}
            </span>
            <div>
              <span className="dh-sd-quiet">
                {feedback ? "Dekki team" : entry.actor ? `@${entry.actor}` : "A maintainer"}
              </span>
              <p className="dh-sd-serif">{note}</p>
            </div>
          </div>
        ) : null}
        {feedback && text(entry.data.excerpt) ? (
          <p className="dh-sd-quiet">
            {entry.data.feedback_id ? "You wrote: " : ""}
            {text(entry.data.excerpt)}
          </p>
        ) : null}
        {question ? (
          <div className="dh-sd-diff">
            <div className="dh-sd-diff__text dh-sd-diff__text--q">{question}</div>
            <p className="dh-sd-quiet">The deck&apos;s maintainers published a fix. Your copy has it already.</p>
          </div>
        ) : null}
        {suggestion
          ? suggestion.items.map((item) => (
              <CardChange
                key={item.id}
                before={item.op === "add" ? null : item.base}
                after={item.op === "remove" ? null : item.proposed}
                head={<span className="dh-pill">{item.op === "add" ? "New card" : item.op === "remove" ? "Remove" : "Change"}</span>}
              />
            ))
          : null}
        {entry.kind === "changes_requested" ? (
          <p className="dh-sd-quiet">
            Edit the card in your copy, then send it again from the deck&apos;s Suggestions tab. Your card stays as you
            have it whatever happens.
          </p>
        ) : null}
        {entry.kind === "member_invited" && !invitationOpen ? (
          <p className="dh-sd-quiet">
            {answered === "accepted"
              ? "You accepted this invitation."
              : answered === "declined"
                ? "You declined this invitation."
                : "This invitation has been answered."}
          </p>
        ) : null}
        {error ? <p className="dh-sd-error">{error}</p> : null}
      </div>
      <div className="dh-panel__foot dh-bench-panel__foot" style={{ display: "flex", gap: 8 }}>
        {invitationOpen ? (
          <>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => answer(false)}>
              Decline
            </button>
            <span className="dh-spacer" />
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => answer(true)}>
              Accept
            </button>
          </>
        ) : href && answered !== "declined" ? (
          <>
            <span className="dh-spacer" />
            <Link className="btn btn-primary btn-sm" href={href}>
              {entry.kind === "suggestion_received"
                ? "Review"
                : feedback
                  ? entry.data.feedback_id
                    ? "Open your feedback"
                    : "See the idea"
                : entry.kind === "mention" || entry.kind === "discussion_reply"
                  ? "Open the discussion"
                  : entry.data.fixed_flag
                    ? "See the change"
                    : "Open the deck"}
            </Link>
          </>
        ) : null}
      </div>
    </>
  );
}
