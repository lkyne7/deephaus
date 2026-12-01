"use client";

import { useState } from "react";
import useSWR from "swr";
import { shortReviewedDate } from "@/lib/decks/deck-list";
import {
  fetchJson,
  replyToThread,
  setThreadStatus,
  sharingKeys,
  startThread,
  type Thread,
  type ThreadComment,
} from "@/lib/community/shared-client";
import { plainText } from "@/lib/community/text-diff";
import { cardQuestion } from "./card-change";
import "./shared-deck.css";

const FILTERS = [
  { key: "open", label: "Open" },
  { key: "resolved", label: "Resolved" },
] as const;

/** Show @names in a message as mentions. */
function MessageText({ body }: { body: string }) {
  const parts = body.split(/(@[A-Za-z0-9_.-]{2,40})/g);
  return (
    <p style={{ margin: "2px 0 0", whiteSpace: "pre-wrap", font: "400 13.5px/20px var(--font-sans)", color: "var(--fg-secondary)" }}>
      {parts.map((part, index) =>
        part.startsWith("@") ? (
          <b key={index} style={{ color: "var(--accent-ink)", fontWeight: 500 }}>
            {part}
          </b>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </p>
  );
}

/**
 * The deck's discussions: about the deck or about one card. Anyone who can see
 * the deck reads and writes them; the author or a maintainer resolves one.
 * `startCard` opens the form for a new discussion about that card.
 */
export function DiscussionsTab({
  publicationId,
  maintainer,
  startCard,
  startThread,
}: {
  publicationId: string;
  maintainer: boolean;
  startCard?: { sourceCardId: string; question: string } | null;
  /** A thread to open first, from a link such as an inbox item. */
  startThread?: string | null;
}) {
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const { data, error, mutate } = useSWR<{ threads: Thread[] }>(sharingKeys.threads(publicationId, filter), fetchJson);
  const threads = data?.threads ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(startThread ?? null);
  const [composing, setComposing] = useState(Boolean(startCard));
  const selected = composing ? null : (threads.find((t) => t.id === selectedId) ?? threads[0] ?? null);

  return (
    <div className="dh-bench">
      <section className="dh-bench-main" aria-label="Discussions">
        <div className="dh-bench-top">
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
              </button>
            ))}
            <span className="dh-spacer" />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setComposing(true)}>
              <i className="ri-add-line" aria-hidden />
              New discussion
            </button>
          </div>
        </div>
        <div className="dh-bench-list" role="listbox" aria-label="Discussions">
          {error ? (
            <p className="dh-sd-error" role="alert" style={{ padding: "12px 16px" }}>
              {error instanceof Error ? error.message : "Could not load the discussions."}
            </p>
          ) : null}
          {data && threads.length === 0 ? (
            <div className="dh-empty">
              <h2>{filter === "open" ? "No open discussions" : "Nothing resolved yet"}</h2>
              <p>Ask about a card, or about the deck as a whole.</p>
            </div>
          ) : null}
          {threads.map((thread) => (
            <button
              key={thread.id}
              type="button"
              role="option"
              aria-selected={selected?.id === thread.id}
              className="dh-sd-row"
              onClick={() => {
                setComposing(false);
                setSelectedId(thread.id);
              }}
            >
              <span className="dh-sd-avatar" aria-hidden>
                {(thread.author ?? "?").slice(0, 2)}
              </span>
              <span className="dh-sd-row__body">
                <span className="dh-sd-row__title">{thread.title}</span>
                <span className="dh-sd-row__line">
                  {thread.card ? `On "${cardQuestion(thread.card)}"` : "About the deck"}
                </span>
                <span className="dh-sd-row__meta">
                  {thread.reply_count === 0 ? "No replies" : `${thread.reply_count} ${thread.reply_count === 1 ? "reply" : "replies"}`} ·{" "}
                  {shortReviewedDate(thread.last_activity_at)}
                </span>
              </span>
              {thread.status === "resolved" ? <span className="dh-sd-badge">Resolved</span> : null}
            </button>
          ))}
        </div>
      </section>
      <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label={composing ? "New discussion" : "Selected discussion"}>
        {composing ? (
          <NewThread
            publicationId={publicationId}
            card={startCard ?? null}
            onCancel={() => setComposing(false)}
            onStarted={(id) => {
              setComposing(false);
              setFilter("open");
              setSelectedId(id);
              void mutate();
            }}
          />
        ) : selected ? (
          <ThreadPanel
            key={selected.id}
            publicationId={publicationId}
            thread={selected}
            canResolve={maintainer || selected.mine}
            onChanged={() => void mutate()}
          />
        ) : (
          <div className="dh-bench-panel__empty">Choose a discussion, or start one.</div>
        )}
      </aside>
    </div>
  );
}

function NewThread({
  publicationId,
  card,
  onCancel,
  onStarted,
}: {
  publicationId: string;
  card: { sourceCardId: string; question: string } | null;
  onCancel: () => void;
  onStarted: (id: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const thread = await startThread(publicationId, {
        title: title.trim(),
        body: body.trim(),
        source_card_id: card?.sourceCardId ?? null,
      });
      onStarted(thread.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the discussion");
      setBusy(false);
    }
  };

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <b className="dh-bench-panel__title">New discussion</b>
      </div>
      <div className="dh-panel__body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {card ? (
          <div className="dh-sd-card" style={{ padding: "12px 14px" }}>
            <span className="dh-sd-quiet">About this card</span>
            <span className="dh-sd-serif" style={{ fontWeight: 500 }}>
              {card.question}
            </span>
          </div>
        ) : (
          <p className="dh-sd-quiet">About the deck as a whole.</p>
        )}
        <input
          className="dh-sd-input"
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title"
          aria-label="Title"
        />
        <textarea
          className="dh-sd-textarea"
          rows={5}
          value={body}
          maxLength={4000}
          onChange={(e) => setBody(e.target.value)}
          placeholder="What's on your mind? @name tells someone."
          aria-label="Message"
        />
        {error ? <p className="dh-sd-error">{error}</p> : null}
      </div>
      <div className="dh-panel__foot dh-bench-panel__foot" style={{ display: "flex", gap: 8 }}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <span className="dh-spacer" />
        <button type="button" className="btn btn-primary btn-sm" onClick={start} disabled={busy || !title.trim() || !body.trim()}>
          Start discussion
        </button>
      </div>
    </>
  );
}

function ThreadPanel({
  publicationId,
  thread,
  canResolve,
  onChanged,
}: {
  publicationId: string;
  thread: Thread;
  canResolve: boolean;
  onChanged: () => void;
}) {
  const key = sharingKeys.thread(publicationId, thread.id);
  const { data, error: loadError, mutate } = useSWR<{ comments: Array<ThreadComment & { author: string | null }> }>(key, fetchJson);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await replyToThread(publicationId, thread.id, reply.trim());
      setReply("");
      await mutate();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not post the reply");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      await setThreadStatus(publicationId, thread.id, thread.status === "open" ? "resolved" : "open");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the discussion");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <b className="dh-bench-panel__title" style={{ flex: 1 }}>
          {thread.title}
        </b>
        {canResolve ? (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={toggle}>
            {thread.status === "open" ? "Resolve" : "Reopen"}
          </button>
        ) : null}
      </div>
      <div className="dh-panel__body" style={{ display: "flex", flexDirection: "column", gap: 14, overflow: "auto" }}>
        {thread.card ? (
          <div className="dh-sd-card" style={{ padding: "12px 14px", gap: 6, background: "var(--bg-surface-2)" }}>
            <span className="dh-sd-quiet">On this card</span>
            <span className="dh-sd-serif" style={{ fontWeight: 500 }}>
              {cardQuestion(thread.card)}
            </span>
            {thread.card.back ? <span className="dh-sd-serif" style={{ color: "var(--fg-tertiary)" }}>{plainText(thread.card.back)}</span> : null}
          </div>
        ) : null}
        {loadError ? (
          <p className="dh-sd-error" role="alert">
            {loadError instanceof Error ? loadError.message : "Could not load this discussion."}
          </p>
        ) : null}
        {(data?.comments ?? []).map((comment) => (
          <div key={comment.id} className="dh-sd-note">
            <span className="dh-sd-avatar" aria-hidden>
              {(comment.author ?? "?").slice(0, 2)}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <span className="dh-sd-quiet">
                <b style={{ color: "var(--fg-primary)", fontWeight: 500 }}>{comment.author ? `@${comment.author}` : "Someone"}</b> ·{" "}
                {shortReviewedDate(comment.created_at)}
              </span>
              <MessageText body={comment.body} />
            </div>
          </div>
        ))}
        {thread.card ? (
          <p className="dh-sd-quiet">
            Agreed on a fix? Edit the card in your copy, then suggest it from the deck&apos;s page.
          </p>
        ) : null}
        {error ? <p className="dh-sd-error">{error}</p> : null}
      </div>
      <div className="dh-panel__foot dh-bench-panel__foot" style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
        <textarea
          className="dh-sd-textarea"
          rows={2}
          value={reply}
          maxLength={4000}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && reply.trim()) void send();
          }}
          placeholder="Reply, or @mention someone"
          aria-label="Reply"
        />
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !reply.trim()} onClick={send}>
          Reply
        </button>
      </div>
    </>
  );
}
