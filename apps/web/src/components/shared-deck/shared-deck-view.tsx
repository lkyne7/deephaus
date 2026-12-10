"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import useSWR, { mutate as mutateGlobal } from "swr";
import { ConfirmDialog } from "@/components/workbench/confirm-dialog";
import { countLabel, learnerLabel } from "@/lib/community/labels";
import {
  actOnSuggestion,
  addSharedDeck,
  AI_VERDICT_LABELS,
  checkSuggestionWithAi,
  type AiCheck,
  answerInvitation,
  fetchJson,
  inviteMaintainer,
  removeMember,
  revertChange,
  sharedKeys,
  SUGGESTION_KIND_LABELS,
  type ChangeCard,
  type ChangeSummary,
  type Member,
  type SharedOverview,
  type Suggestion,
} from "@/lib/community/shared-client";
import { deckHref } from "@/lib/decks/deck-link";
import { shortReviewedDate } from "@/lib/decks/deck-list";
import { CardChange, cardQuestion } from "./card-change";
import { ChangesDialog } from "./changes-dialog";
import { subjectLabel } from "@/lib/community/subjects";
import { DiscussionsTab } from "./discussions-tab";
import { FlagsBench } from "./flags-bench";
import { ShareDialog } from "./share-dialog";
import "@/components/workbench/workbench.css";
import "./shared-deck.css";

const TABS = ["overview", "suggestions", "discussions", "history", "people"] as const;
type Tab = (typeof TABS)[number];

function initials(name: string | null | undefined) {
  return (name ?? "?").replace(/^@/, "").slice(0, 2);
}

function Avatar({ name }: { name: string | null | undefined }) {
  return (
    <span className="dh-sd-avatar" aria-hidden>
      {initials(name)}
    </span>
  );
}

function when(iso: string | null | undefined) {
  return iso ? shortReviewedDate(iso) : "";
}

function changeLine(change: ChangeSummary) {
  const parts = [
    change.edited ? `${change.edited} edited` : null,
    change.added ? `${change.added} added` : null,
    change.removed ? `${change.removed} removed` : null,
  ].filter(Boolean);
  return parts.join(" · ") || "No card changes";
}

function changeTitle(change: ChangeSummary) {
  const who = change.author ? `@${change.author}` : "Someone";
  if (change.kind === "revert") return `${who} undid a change`;
  const count = change.added + change.edited + change.removed;
  return `${who} published ${countLabel(count, "change")}`;
}

export function SharedDeckView({ publicationId }: { publicationId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const tab: Tab = TABS.includes(params.get("tab") as Tab) ? (params.get("tab") as Tab) : "overview";
  // An unlisted deck opened from its link carries `?key=`.
  const key = params.get("key");
  const { data, error, mutate } = useSWR<SharedOverview>(
    `${sharedKeys.overview(publicationId)}${key ? `?key=${encodeURIComponent(key)}` : ""}`,
    fetchJson,
  );
  const [changesOpen, setChangesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const urlCard = params.get("card");
  const [startCard, setStartCard] = useState<{ sourceCardId: string; question: string } | null>(
    urlCard ? { sourceCardId: urlCard, question: params.get("q") ?? "This card" } : null,
  );

  const setTab = (next: Tab) => {
    const search = new URLSearchParams(params.toString());
    search.delete("card");
    search.delete("q");
    if (next === "overview") search.delete("tab");
    else search.set("tab", next);
    router.replace(`/shared/${publicationId}${search.size ? `?${search}` : ""}`, { scroll: false });
  };

  if (error) {
    return (
      <div className="dh-empty">
        <h2>This deck isn&apos;t available</h2>
        <p>{error.message}</p>
        <Link className="btn btn-secondary" href="/community">
          Back to Community
        </Link>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="dh-sd" aria-busy>
        <div className="dh-sd-head" style={{ minHeight: 120 }} />
      </div>
    );
  }

  const { publication, access, members, counts } = data;
  const maintainer = access.role === "owner" || access.role === "maintainer";
  const owner = members.find((m) => m.role === "owner");
  const others = members.filter((m) => m.role === "maintainer" && m.status === "active").length;

  const refresh = () => {
    void mutate();
    void mutateGlobal((key) => typeof key === "string" && key.startsWith(`/api/shared/${publicationId}`));
  };

  return (
    <div className="dh-sd">
      <header className="dh-sd-head">
        <div className="dh-sd-head__row">
          <div className="dh-sd-head__title">
            <nav className="dh-sd-meta" aria-label="Breadcrumb">
              <Link href="/community">Community</Link>
              <i className="ri-arrow-right-s-line" aria-hidden />
              <span>{subjectLabel(publication.subject) ?? "Shared deck"}</span>
            </nav>
            <h1>{publication.title}</h1>
            <div className="dh-sd-meta">
              <span className="dh-pill dh-pill--accent">
                <i className="ri-team-line" aria-hidden />
                Shared deck
              </span>
              <span>
                Kept up by <b>{owner?.username ? `@${owner.username}` : "its owner"}</b>
                {others > 0 ? ` and ${countLabel(others, "maintainer")}` : ""}
              </span>
              <span>·</span>
              <span>{learnerLabel(publication.subscriber_count)}</span>
              <span>·</span>
              <span>{countLabel(publication.card_count, "card")}</span>
              {publication.visibility && publication.visibility !== "public" ? (
                <span className="dh-pill">
                  <i className={publication.visibility === "private" ? "ri-lock-line" : "ri-links-line"} aria-hidden />
                  {VISIBILITY_LABELS[publication.visibility]}
                </span>
              ) : null}
            </div>
          </div>
          <div className="dh-sd-head__actions">
            {access.role ? <span className="dh-pill">{roleLabel(access.role)}</span> : null}
            {counts.pending > 0 ? (
              <button type="button" className="btn btn-primary" onClick={() => setChangesOpen(true)}>
                {maintainer ? "Publish" : "Suggest"} {countLabel(counts.pending, "change")}
              </button>
            ) : null}
            {access.role ? (
              <button type="button" className="btn btn-secondary" onClick={() => setShareOpen(true)}>
                <i className="ri-user-add-line" aria-hidden />
                Share
              </button>
            ) : null}
            {access.localProjectId ? (
              <Link className="btn btn-secondary" href={deckHref(access.localProjectId)}>
                Open {access.role === "owner" ? "your deck" : "your copy"}
              </Link>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={adding}
                onClick={async () => {
                  setAdding(true);
                  try {
                    await addSharedDeck(publication.id, key);
                    setNotice("Added to your decks. You get every update and can suggest changes.");
                    refresh();
                  } catch (e) {
                    setNotice(e instanceof Error ? e.message : "Could not add this deck");
                  } finally {
                    setAdding(false);
                  }
                }}
              >
                Add to my decks
              </button>
            )}
          </div>
        </div>
        {access.invited ? (
          <InvitationBar publicationId={publicationId} role={access.invitedRole ?? "maintainer"} onAnswered={refresh} />
        ) : null}
        {notice ? (
          <div className="dh-note" role="status">
            <i className="ri-check-line" aria-hidden style={{ color: "var(--accent)" }} />
            {notice}
          </div>
        ) : null}
        <nav className="dh-tabs" role="tablist" aria-label="Shared deck">
          {TABS.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              onClick={() => setTab(name)}
            >
              {TAB_LABELS[name]}
              {name === "suggestions" && maintainer && counts.openSuggestions > 0 ? (
                <span className="dh-sd-count dh-sd-count--due">{counts.openSuggestions}</span>
              ) : null}
              {name === "suggestions" && !maintainer && counts.mineOpen > 0 ? (
                <span className="dh-sd-count">{counts.mineOpen} yours</span>
              ) : null}
            </button>
          ))}
        </nav>
      </header>

      <div className="dh-sd-body">
        {tab === "overview" ? <OverviewTab data={data} onOpenHistory={() => setTab("history")} /> : null}
        {tab === "suggestions" ? (
          <SuggestionsTab
            publicationId={publicationId}
            maintainer={maintainer}
            onChanged={refresh}
            onDiscuss={(sourceCardId, question) => {
              setStartCard({ sourceCardId, question });
              setTab("discussions");
            }}
          />
        ) : null}
        {tab === "discussions" ? (
          <DiscussionsTab
            key={startCard?.sourceCardId ?? "all"}
            publicationId={publicationId}
            maintainer={maintainer}
            startCard={startCard}
            startThread={params.get("thread")}
          />
        ) : null}
        {tab === "history" ? (
          <HistoryTab publicationId={publicationId} maintainer={maintainer} onChanged={refresh} />
        ) : null}
        {tab === "people" ? (
          <PeopleTab
            publicationId={publicationId}
            members={members}
            role={access.role}
            viewerId={access.userId}
            onChanged={refresh}
          />
        ) : null}
      </div>

      {shareOpen ? (
        <ShareDialog
          publicationId={publicationId}
          title={publication.title}
          role={access.role}
          members={members}
          onClose={() => setShareOpen(false)}
          onChanged={refresh}
        />
      ) : null}
      {changesOpen ? (
        <ChangesDialog
          publicationId={publicationId}
          deckTitle={publication.title}
          publish={maintainer}
          onClose={() => setChangesOpen(false)}
          onDone={(message) => {
            setChangesOpen(false);
            setNotice(message);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

const VISIBILITY_LABELS = {
  public: "Public",
  unlisted: "Anyone with the link",
  university: "Your university",
  private: "Private",
} as const;

const TAB_LABELS: Record<Tab, string> = {
  overview: "Overview",
  suggestions: "Suggestions",
  discussions: "Discussions",
  history: "History",
  people: "People",
};

function roleLabel(role: NonNullable<SharedOverview["access"]["role"]>) {
  return role === "owner" ? "You own this deck" : role === "maintainer" ? "You maintain this deck" : "You can suggest";
}

/** A tab's list that couldn't be loaded says so, rather than showing nothing. */
function LoadError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p className="dh-sd-error" role="alert" style={{ padding: "12px 16px" }}>
      {error instanceof Error ? error.message : "Could not load this."}
    </p>
  );
}

function InvitationBar({
  publicationId,
  role,
  onAnswered,
}: {
  publicationId: string;
  role: "maintainer" | "learner";
  onAnswered: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (accept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await answerInvitation(publicationId, accept);
      onAnswered();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not answer");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="dh-sd-changes">
      <span className="dh-sd-dot" aria-hidden />
      <span className="dh-sd-changes__text">
        {role === "learner" ? (
          <>
            <b>You&apos;re invited to this deck.</b> Accept to study it and suggest changes.
          </>
        ) : (
          <>
            <b>You&apos;re invited to maintain this deck.</b> Maintainers review suggestions and publish changes.
          </>
        )}
        {error ? <span className="dh-sd-error"> {error}</span> : null}
      </span>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => answer(false)}>
        Decline
      </button>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => answer(true)}>
        Accept
      </button>
    </div>
  );
}

function OverviewTab({ data, onOpenHistory }: { data: SharedOverview; onOpenHistory: () => void }) {
  const { publication, changes, members, counts, access } = data;
  // Invited learners of a private deck are members too; they don't keep the deck up.
  const maintainers = members.filter((m) => m.status === "active" && m.role !== "learner");
  return (
    <div className="dh-sd-scroll">
      <div className="dh-sd-columns">
        <main aria-labelledby="sd-new">
          <div style={{ display: "flex", alignItems: "baseline" }}>
            <h2 id="sd-new" className="dh-sd-h2" style={{ flex: 1 }}>
              What&apos;s new
            </h2>
            <button type="button" className="dh-sd-link dh-sd-muted" onClick={onOpenHistory}>
              All history
            </button>
          </div>
          {changes.length === 0 ? (
            <p className="dh-sd-muted">No changes yet.</p>
          ) : (
            changes.map((change, index) => (
              <article key={change.id} className={index === 0 ? "dh-sd-card" : "dh-sd-feed-item"}>
                <div className="dh-sd-person">
                  <Avatar name={change.author} />
                  <span className="dh-sd-muted" style={{ flex: 1 }}>
                    <b style={{ color: "var(--fg-primary)", fontWeight: 500 }}>{changeTitle(change)}</b> ·{" "}
                    {when(change.created_at)}
                  </span>
                </div>
                {change.summary ? <p className="dh-sd-serif">{change.summary}</p> : null}
                <p className="dh-sd-quiet">
                  {changeLine(change)}
                  {change.accepted_by_name ? ` · accepted by @${change.accepted_by_name}` : ""}
                </p>
              </article>
            ))
          )}
        </main>
        <aside>
          {access.role === "learner" || access.role === "maintainer" ? (
            <section className="dh-sd-card" aria-label="Your copy">
              <h2 className="dh-sd-h2">Your copy</h2>
              <div className="dh-sd-stats">
                <div>
                  <b>{counts.pending}</b>
                  <span>not suggested</span>
                </div>
                <div>
                  <b>{counts.mineOpen}</b>
                  <span>waiting</span>
                </div>
                <div>
                  <b>{counts.mineAccepted}</b>
                  <span>accepted</span>
                </div>
              </div>
              <p className="dh-sd-quiet">
                Your edits stay yours. When the deck changes a card you edited, it updates only the fields you
                didn&apos;t touch.
              </p>
            </section>
          ) : null}
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }} aria-label="About">
            <h2 className="dh-sd-h2">About</h2>
            {publication.description ? <p className="dh-sd-muted">{publication.description}</p> : null}
            <div className="dh-sd-stats">
              <div>
                <b>{publication.card_count.toLocaleString()}</b>
                <span>{publication.card_count === 1 ? "card" : "cards"}</span>
              </div>
              <div>
                <b>{publication.subscriber_count.toLocaleString()}</b>
                <span>{publication.subscriber_count === 1 ? "learner" : "learners"}</span>
              </div>
              <div>
                <b>{publication.rating_count > 0 ? Number(publication.avg_rating).toFixed(1) : "New"}</b>
                <span>{publication.rating_count > 0 ? countLabel(publication.rating_count, "rating") : "no ratings"}</span>
              </div>
            </div>
          </section>
          <section style={{ display: "flex", flexDirection: "column", gap: 6 }} aria-label="Maintainers">
            <h2 className="dh-sd-h2">Maintainers</h2>
            {maintainers.map((member) => (
              <div key={member.user_id} className="dh-sd-person">
                <Avatar name={member.username} />
                <span className="dh-sd-muted" style={{ flex: 1, color: "var(--fg-primary)" }}>
                  {member.username ? `@${member.username}` : "Someone"}
                </span>
                <span className="dh-sd-quiet">{member.role === "owner" ? "Owner" : "Maintainer"}</span>
              </div>
            ))}
          </section>
          <p className="dh-sd-quiet" style={{ paddingTop: 12, borderTop: "1px solid var(--border-secondary)" }}>
            Anyone who adds this deck can suggest changes. Maintainers review each one, and every change is kept in
            History.
          </p>
        </aside>
      </div>
    </div>
  );
}

const SUGGESTION_FILTERS = [
  { key: "open", label: "Open" },
  { key: "returned", label: "Sent back" },
  { key: "closed", label: "Closed" },
] as const;

function statusBadge(status: Suggestion["status"]) {
  switch (status) {
    case "open":
      return <span className="dh-sd-badge">Waiting for review</span>;
    case "changes_requested":
      return <span className="dh-sd-badge dh-sd-badge--mine">Changes asked</span>;
    case "accepted":
      return <span className="dh-sd-badge dh-sd-badge--new">Accepted</span>;
    case "rejected":
      return <span className="dh-sd-badge dh-sd-badge--danger">Not accepted</span>;
    default:
      return <span className="dh-sd-badge">Withdrawn</span>;
  }
}

function suggestionTitle(suggestion: Suggestion) {
  if (suggestion.note) return suggestion.note;
  const first = suggestion.items[0];
  const what = first ? cardQuestion(first.proposed ?? first.base) : "";
  if (suggestion.items.length === 1) {
    return first?.op === "add" ? `New card: ${what}` : first?.op === "remove" ? `Remove "${what}"` : `Change "${what}"`;
  }
  return `${suggestion.items.length} cards, starting with "${what}"`;
}

function SuggestionsTab({
  publicationId,
  maintainer,
  onChanged,
  onDiscuss,
}: {
  publicationId: string;
  maintainer: boolean;
  onChanged: () => void;
  onDiscuss: (sourceCardId: string, question: string) => void;
}) {
  const [filter, setFilter] = useState<(typeof SUGGESTION_FILTERS)[number]["key"] | "flags">("open");
  const key = sharedKeys.suggestions(publicationId, filter === "flags" ? "open" : filter);
  const { data, error, mutate } = useSWR<{ suggestions: Suggestion[] }>(key, fetchJson);
  const suggestions = data?.suggestions ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = suggestions.find((s) => s.id === selectedId) ?? suggestions[0] ?? null;

  const filters = (
    <div className="dh-bench-filters">
      {SUGGESTION_FILTERS.map((option) => (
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
      {maintainer ? (
        <button type="button" className="dh-filter" aria-pressed={filter === "flags"} onClick={() => setFilter("flags")}>
          <i className="ri-flag-line" aria-hidden />
          Flags
        </button>
      ) : null}
      <span className="dh-spacer" />
      {!maintainer ? <span className="dh-bench-count">Your suggestions</span> : null}
    </div>
  );
  if (filter === "flags") return <FlagsBench publicationId={publicationId} filters={filters} onDiscuss={onDiscuss} />;

  return (
    <div className="dh-bench">
      <section className="dh-bench-main" aria-label="Suggestions">
        <div className="dh-bench-top">
          {filters}
        </div>
        <div className="dh-bench-list" role="listbox" aria-label="Suggestions">
          <LoadError error={error} />
          {data && suggestions.length === 0 ? (
            <div className="dh-empty">
              <h2>{filter === "open" ? "Nothing waiting" : "Nothing here"}</h2>
              <p>
                {maintainer
                  ? "Suggestions from learners show up here."
                  : "Edit a card in your copy, then suggest it from the deck's page."}
              </p>
            </div>
          ) : null}
          {suggestions.map((suggestion) => (
            <button
              key={suggestion.id}
              type="button"
              role="option"
              aria-selected={selected?.id === suggestion.id}
              className="dh-sd-row"
              onClick={() => setSelectedId(suggestion.id)}
            >
              <Avatar name={suggestion.author} />
              <span className="dh-sd-row__body">
                <span className="dh-sd-row__title">{suggestionTitle(suggestion)}</span>
                <span className="dh-sd-row__line">
                  {suggestion.author ? `@${suggestion.author}` : "Someone"} ·{" "}
                  {countLabel(suggestion.items.length, "card")} ·{" "}
                  {SUGGESTION_KIND_LABELS[suggestion.items[0]?.kind ?? "other"]}
                </span>
                <span className="dh-sd-row__meta">{when(suggestion.created_at)}</span>
              </span>
              {suggestion.items.some(
                (item) => item.op === "edit" && item.base_revision != null && item.current_revision !== item.base_revision,
              ) ? (
                <span className="dh-sd-badge dh-sd-badge--mine">Deck changed since</span>
              ) : (
                statusBadge(suggestion.status)
              )}
            </button>
          ))}
        </div>
      </section>
      <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected suggestion">
        {selected ? (
          <SuggestionPanel
            key={selected.id}
            publicationId={publicationId}
            suggestion={selected}
            maintainer={maintainer}
            onChanged={() => {
              void mutate();
              onChanged();
            }}
          />
        ) : (
          <div className="dh-bench-panel__empty">Choose a suggestion to see it.</div>
        )}
      </aside>
    </div>
  );
}

function SuggestionPanel({
  publicationId,
  suggestion,
  maintainer,
  onChanged,
}: {
  publicationId: string;
  suggestion: Suggestion;
  maintainer: boolean;
  onChanged: () => void;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<AiCheck | null>(suggestion.ai_check ?? null);
  const [checking, setChecking] = useState(false);
  const active = suggestion.status === "open" || suggestion.status === "changes_requested";

  const runCheck = async () => {
    setChecking(true);
    setError(null);
    try {
      const result = await checkSuggestionWithAi(publicationId, suggestion.id);
      setCheck(result.check);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check it");
    } finally {
      setChecking(false);
    }
  };

  const act = async (action: "accept" | "reject" | "request_changes" | "withdraw" | "resubmit") => {
    setBusy(true);
    setError(null);
    try {
      await actOnSuggestion(publicationId, suggestion.id, { action, note: note.trim() || null });
      setNote("");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the suggestion");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <b className="dh-bench-panel__title">{suggestionTitle(suggestion)}</b>
      </div>
      <div className="dh-panel__body" style={{ display: "flex", flexDirection: "column", gap: 14, overflow: "auto" }}>
        <div className="dh-sd-person">
          <Avatar name={suggestion.author} />
          <span className="dh-sd-muted" style={{ flex: 1 }}>
            <b style={{ color: "var(--fg-primary)", fontWeight: 500 }}>
              {suggestion.author ? `@${suggestion.author}` : "Someone"}
            </b>{" "}
            · {when(suggestion.created_at)}
          </span>
          {statusBadge(suggestion.status)}
        </div>
        {maintainer && active && !check ? (
          <button type="button" className="btn btn-secondary btn-sm" style={{ alignSelf: "flex-start" }} disabled={checking} onClick={runCheck}>
            <i className={checking ? "ri-loader-4-line icon-spin" : "ri-sparkling-line"} aria-hidden />
            {checking ? "Checking…" : "Check with AI"}
          </button>
        ) : null}
        {check ? (
          <div className="dh-sd-card" style={{ gap: 6, padding: "12px 14px", background: "var(--bg-surface-2)" }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <i className="ri-sparkling-line" aria-hidden style={{ color: "var(--fg-tertiary)" }} />
              <span className={`dh-sd-badge${check.verdict === "looks_right" ? " dh-sd-badge--new" : check.verdict === "likely_wrong" ? " dh-sd-badge--danger" : " dh-sd-badge--mine"}`}>
                {AI_VERDICT_LABELS[check.verdict]}
              </span>
              <span className="dh-sd-quiet">AI check · advice, not a decision</span>
            </span>
            <p className="dh-sd-muted">{check.summary}</p>
          </div>
        ) : null}
        {suggestion.items.map((item, itemIndex) => {
          const stale = item.op === "edit" && item.base_revision != null && item.current_revision !== item.base_revision;
          const aiNotes = check?.items[itemIndex]?.notes ?? [];
          return (
            <div key={item.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <CardChange
                before={item.op === "add" ? null : item.base}
                after={item.op === "remove" ? null : item.proposed}
                head={
                  <>
                    <span className="dh-pill">{item.op === "add" ? "New card" : item.op === "remove" ? "Remove" : SUGGESTION_KIND_LABELS[item.kind]}</span>
                    {stale ? <span className="dh-sd-badge dh-sd-badge--mine">Deck changed since</span> : null}
                  </>
                }
                footer={
                  item.reason || item.source_url ? (
                    <p className="dh-sd-muted">
                      {item.reason ? `"${item.reason}"` : null}
                      {item.source_url ? (
                        <span className="dh-sd-quiet" style={{ display: "block" }}>
                          <i className="ri-links-line" aria-hidden /> {item.source_url}
                        </span>
                      ) : null}
                    </p>
                  ) : null
                }
              />
              {aiNotes.length > 0 ? (
                <ul className="dh-sd-quiet" style={{ margin: 0, paddingLeft: 18 }}>
                  {aiNotes.map((text, noteIndex) => (
                    <li key={noteIndex}>{text}</li>
                  ))}
                </ul>
              ) : null}
              {stale && item.current ? (
                <p className="dh-sd-quiet">
                  The deck now says: &quot;{cardQuestion(item.current)}&quot;. Accepting applies only the fields this suggestion
                  changed.
                </p>
              ) : null}
            </div>
          );
        })}
        {suggestion.resolution_note ? (
          <div className="dh-sd-note">
            <Avatar name={suggestion.resolved_by_name} />
            <div>
              <span className="dh-sd-quiet">@{suggestion.resolved_by_name ?? "maintainer"}</span>
              <p>{suggestion.resolution_note}</p>
            </div>
          </div>
        ) : null}
        {active && (maintainer || suggestion.mine) ? (
          <textarea
            className="dh-sd-textarea"
            rows={2}
            value={note}
            maxLength={1000}
            onChange={(e) => setNote(e.target.value)}
            placeholder={maintainer ? "Note for the author (shown with your decision)" : "Note"}
            aria-label="Note"
          />
        ) : null}
        {error ? (
          <p className="dh-sd-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      {active ? (
        <div className="dh-panel__foot dh-bench-panel__foot" style={{ display: "flex", gap: 8 }}>
          {maintainer && !suggestion.mine ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" style={{ color: "var(--danger)" }} disabled={busy} onClick={() => act("reject")}>
                Reject
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act("request_changes")}>
                Ask for changes
              </button>
              <span className="dh-spacer" />
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("accept")}>
                Accept
              </button>
            </>
          ) : null}
          {suggestion.mine ? (
            <>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act("withdraw")}>
                Withdraw
              </button>
              <span className="dh-spacer" />
              {suggestion.status === "changes_requested" ? (
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("resubmit")}>
                  Send again with my edits
                </button>
              ) : maintainer ? (
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act("accept")}>
                  Publish it
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function HistoryTab({
  publicationId,
  maintainer,
  onChanged,
}: {
  publicationId: string;
  maintainer: boolean;
  onChanged: () => void;
}) {
  const { data, error, mutate } = useSWR<{ changes: ChangeSummary[] }>(sharedKeys.changes(publicationId), fetchJson);
  const changes = useMemo(() => data?.changes ?? [], [data]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = changes.find((c) => c.id === selectedId) ?? changes[0] ?? null;

  const byDay = useMemo(() => {
    const groups: Array<{ day: string; changes: ChangeSummary[] }> = [];
    for (const change of changes) {
      const day = new Date(change.created_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
      const last = groups[groups.length - 1];
      if (last?.day === day) last.changes.push(change);
      else groups.push({ day, changes: [change] });
    }
    return groups;
  }, [changes]);

  return (
    <div className="dh-bench">
      <section className="dh-bench-main" aria-label="History">
        <div className="dh-bench-list" role="listbox" aria-label="Changes" style={{ paddingTop: 12 }}>
          <LoadError error={error} />
          {data && changes.length === 0 ? (
            <div className="dh-empty">
              <h2>No history yet</h2>
              <p>Each publish shows up here, with what it changed.</p>
            </div>
          ) : null}
          {byDay.map((group) => (
            <div key={group.day}>
              <div className="dh-sd-day">{group.day}</div>
              {group.changes.map((change) => (
                <button
                  key={change.id}
                  type="button"
                  role="option"
                  aria-selected={selected?.id === change.id}
                  className="dh-sd-row"
                  onClick={() => setSelectedId(change.id)}
                >
                  <Avatar name={change.author} />
                  <span className="dh-sd-row__body">
                    <span className="dh-sd-row__line" style={{ color: "var(--fg-primary)" }}>
                      {changeTitle(change)}
                    </span>
                    {change.summary ? <span className="dh-sd-serif" style={{ fontSize: 15, lineHeight: "22px" }}>{change.summary}</span> : null}
                    <span className="dh-sd-row__meta">
                      {changeLine(change)}
                      {change.accepted_by_name ? ` · accepted by @${change.accepted_by_name}` : ""}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </section>
      <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected change">
        {selected ? (
          <ChangePanel
            key={selected.id}
            publicationId={publicationId}
            change={selected}
            maintainer={maintainer}
            onReverted={() => {
              void mutate();
              onChanged();
            }}
          />
        ) : (
          <div className="dh-bench-panel__empty">Choose a change to see it.</div>
        )}
      </aside>
    </div>
  );
}

function ChangePanel({
  publicationId,
  change,
  maintainer,
  onReverted,
}: {
  publicationId: string;
  change: ChangeSummary;
  maintainer: boolean;
  onReverted: () => void;
}) {
  const { data, error: loadError } = useSWR<{ cards: ChangeCard[] }>(sharedKeys.change(publicationId, change.id), fetchJson);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cards = data?.cards ?? [];
  const total = change.added + change.edited + change.removed;

  const revert = async () => {
    setBusy(true);
    setError(null);
    try {
      await revertChange(publicationId, change.id);
      setConfirm(false);
      onReverted();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not undo the change");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <span style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
          <b className="dh-bench-panel__title">
            {countLabel(total, "change")} · {when(change.created_at)}
          </b>
          <span className="dh-sd-quiet">Version {change.version}</span>
        </span>
      </div>
      <div className="dh-panel__body" style={{ display: "flex", flexDirection: "column", gap: 12, overflow: "auto" }}>
        <LoadError error={loadError} />
        {data && cards.length === 0 ? (
          <p className="dh-sd-muted">This change was published before card history was kept.</p>
        ) : null}
        {cards.map((card) => (
          <CardChange
            key={`${card.source_card_id}-${card.revision}`}
            before={card.before}
            after={card.after}
            head={
              <span className={`dh-pill${card.op === "add" ? " dh-pill--accent" : ""}`} style={card.op === "remove" ? { color: "var(--danger)" } : undefined}>
                {card.op === "add" ? "Added" : card.op === "remove" ? "Removed" : "Edited"}
              </span>
            }
            footer={!card.current ? <span className="dh-sd-quiet">Changed again since.</span> : null}
          />
        ))}
        {error ? <p className="dh-sd-error">{error}</p> : null}
      </div>
      {maintainer && cards.length > 0 ? (
        <div className="dh-panel__foot dh-bench-panel__foot" style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn btn-ghost btn-sm" style={{ color: "var(--danger)" }} onClick={() => setConfirm(true)}>
            Undo this change
          </button>
          <span className="dh-sd-quiet" style={{ flex: 1, textAlign: "right" }}>
            An undo is a new change. Nothing is lost.
          </span>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirm}
        title="Undo this change?"
        confirmLabel="Undo it"
        busy={busy}
        error={error}
        onConfirm={revert}
        onCancel={() => setConfirm(false)}
      >
        Every card it touched goes back to what it said before, in the deck and in every learner&apos;s copy. Learners&apos;
        own edits stay theirs.
      </ConfirmDialog>
    </>
  );
}

function PeopleTab({
  publicationId,
  members,
  role,
  viewerId,
  onChanged,
}: {
  publicationId: string;
  members: Member[];
  role: SharedOverview["access"]["role"];
  viewerId: string;
  onChanged: () => void;
}) {
  const maintainer = role === "owner" || role === "maintainer";
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const invite = async () => {
    if (!username.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const invited = await inviteMaintainer(publicationId, username.trim());
      setUsername("");
      setMessage({ text: `Invited @${invited.username}. They'll see it in their inbox.`, error: false });
      onChanged();
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : "Could not invite them", error: true });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (member: Member) => {
    setBusy(true);
    setMessage(null);
    try {
      await removeMember(publicationId, member.user_id);
      onChanged();
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : "Could not remove them", error: true });
    } finally {
      setBusy(false);
    }
  };

  // People invited to learn from a private deck; only its maintainers are sent them.
  const learners = members.filter((member) => member.role === "learner");
  const person = (member: Member) => (
    <div key={member.user_id} className="dh-sd-person" style={{ minHeight: 44 }}>
      <Avatar name={member.username} />
      <span style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <span className="dh-sd-muted" style={{ color: "var(--fg-primary)" }}>
          {member.username ? `@${member.username}` : "Someone"}
        </span>
        <span className="dh-sd-quiet">
          {member.role === "owner"
            ? "Owner"
            : member.status === "invited"
              ? "Invited, not joined yet"
              : member.role === "learner"
                ? "Learner"
                : "Maintainer"}
        </span>
      </span>
      {member.role !== "owner" && (role === "owner" || (maintainer && member.role === "learner")) ? (
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => remove(member)}>
          {member.status === "invited" ? "Cancel invitation" : "Remove"}
        </button>
      ) : null}
    </div>
  );

  return (
    <div className="dh-sd-scroll">
      <div className="dh-sd-columns" style={{ maxWidth: 720 }}>
        <main>
          {maintainer ? (
            <section className="dh-sd-card" aria-label="Invite a maintainer">
              <h2 className="dh-sd-h2">Invite a maintainer</h2>
              <p className="dh-sd-muted">Maintainers review suggestions, publish changes and can undo them.</p>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="dh-sd-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void invite();
                  }}
                  placeholder="Username"
                  aria-label="Username"
                  maxLength={60}
                />
                <button type="button" className="btn btn-primary" disabled={busy || !username.trim()} onClick={invite}>
                  Invite
                </button>
              </div>
              {message ? (
                <p className={message.error ? "dh-sd-error" : "dh-sd-muted"} role={message.error ? "alert" : "status"}>
                  {message.text}
                </p>
              ) : null}
            </section>
          ) : null}
          <section aria-label="Maintainers" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <div className="dh-sd-day" style={{ paddingLeft: 0 }}>
              Maintainers
            </div>
            {members.filter((member) => member.role !== "learner").map(person)}
            {role === "maintainer" ? (
              <button
                type="button"
                className="dh-sd-link dh-sd-quiet"
                style={{ alignSelf: "flex-start", marginTop: 8 }}
                disabled={busy}
                onClick={() => {
                  const me = members.find((m) => m.user_id === viewerId);
                  if (me) void remove(me);
                }}
              >
                Step down as a maintainer
              </button>
            ) : null}
          </section>
          {learners.length > 0 ? (
            <section aria-label="Learners" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <div className="dh-sd-day" style={{ paddingLeft: 0 }}>
                Learners
              </div>
              {learners.map(person)}
            </section>
          ) : null}
        </main>
      </div>
    </div>
  );
}
