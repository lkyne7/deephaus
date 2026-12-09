"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import useSWR from "swr";
import {
  AdminHead,
  AdminListSkeleton,
  errorText,
  Facts,
  fullDate,
  PanelSection,
  VISIBILITY_LABELS,
  type AdminTab,
} from "@/components/admin/admin-parts";
import { VerifiedMark } from "@/components/community/community-deck-list";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { BenchPanelClose, BenchPanelProvider, BenchResizer, useBenchPanel } from "@/components/workbench/bench-resizer";
import { ConfirmDialog } from "@/components/workbench/confirm-dialog";
import { handleListKeyDown, useSlashToSearch } from "@/components/workbench/list-keyboard";
import { useCollapsingHead } from "@/components/workbench/use-collapsing-head";
import { useListSelection } from "@/components/workbench/use-list-selection";
import { useSettled } from "@/components/workbench/use-settled";
import { adminFetch, type AdminDeck } from "@/lib/admin/client";
import { countLabel, learnerLabel } from "@/lib/community/labels";

type DeckFilter = "all" | "verified" | "unverified" | "reported";

const DECK_FILTERS: Array<{ key: DeckFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "verified", label: "Verified" },
  { key: "unverified", label: "Not verified" },
  { key: "reported", label: "Reported" },
];

const NO_DECKS: AdminDeck[] = [];

export function AdminDecks({ onTab }: { onTab: (tab: AdminTab) => void }) {
  const benchPanel = useBenchPanel("admin");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const headCollapsed = useCollapsingHead(listRef);
  useSlashToSearch(searchRef);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<DeckFilter>("all");
  const q = useSettled(query.trim(), 250);
  const { data, error, mutate } = useSWR<{ decks: AdminDeck[] }>(
    `/api/admin/decks?q=${encodeURIComponent(q)}&filter=${filter}`,
    adminFetch,
    { keepPreviousData: true },
  );
  const decks = data?.decks ?? NO_DECKS;
  const { focusedId, focused, focusOnly, moveFocus } = useListSelection(decks);

  return (
    <BenchPanelProvider value={benchPanel}>
      <div className="dh-bench dh-admin" {...benchPanel.benchProps}>
        <BenchResizer panel={benchPanel} />
        <div className="dh-bench-main">
          <div className="dh-bench-top" data-head={headCollapsed ? "collapsed" : "open"}>
            <AdminHead tab="decks" onTab={onTab} />
            <label className="untitled-search dh-bench-search">
              <i className="ri-search-line" aria-hidden />
              <input
                ref={searchRef}
                type="search"
                className="untitled-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by title, deck id or publisher id…"
                aria-label="Search decks"
              />
              <kbd className="dh-kbd">/</kbd>
            </label>
            <div className="dh-bench-filters">
              {DECK_FILTERS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className="dh-filter"
                  aria-pressed={filter === option.key}
                  onClick={() => setFilter(option.key)}
                >
                  {option.label}
                </button>
              ))}
              <span className="dh-spacer" />
              {data ? <span className="dh-bench-count">{countLabel(decks.length, "deck")}</span> : null}
            </div>
          </div>

          <div
            ref={listRef}
            className="dh-bench-list"
            role="list"
            aria-label="Community decks"
            tabIndex={0}
            onKeyDown={(e) =>
              handleListKeyDown(e, {
                moveFocus,
                toggleFocused: () => undefined,
                selectAll: () => undefined,
                clearSelection: () => undefined,
                hasSelection: false,
                homeEnd: true,
              })
            }
          >
            {!data && error ? (
              <LoadErrorState label="community decks" onRetry={() => void mutate()} />
            ) : !data ? (
              <AdminListSkeleton label="Loading community decks" />
            ) : decks.length === 0 ? (
              <div className="dh-empty">
                <h2>No decks match</h2>
                <p>Try another search or filter.</p>
              </div>
            ) : (
              decks.map((deck) => (
                <div
                  key={deck.id}
                  role="listitem"
                  aria-current={deck.id === focusedId ? "true" : undefined}
                  className={`dh-bench-row dh-community-row${deck.id === focusedId ? " is-selected" : ""}`}
                  onClick={() => {
                    benchPanel.show();
                    focusOnly(deck.id);
                  }}
                >
                  <div className="dh-bench-row__body">
                    <div className="dh-community-row__title">
                      {deck.title}
                      {deck.verified_at ? <VerifiedMark /> : null}
                    </div>
                    <div className="dh-community-row__desc">{deck.description?.trim() || "No description"}</div>
                    <div className="dh-community-row__meta">
                      {[
                        countLabel(deck.card_count, "card"),
                        learnerLabel(deck.subscriber_count),
                        deck.author ? `@${deck.author}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  {deck.open_reports > 0 ? (
                    <span className="dh-pill dh-admin-pill--danger">{countLabel(deck.open_reports, "report")}</span>
                  ) : null}
                  <span className="dh-pill dh-pill--outline">{VISIBILITY_LABELS[deck.visibility ?? "public"]}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected deck">
          {focused ? (
            <DeckPanel key={focused.id} deck={focused} onChanged={() => void mutate()} />
          ) : (
            <div className="dh-bench-panel__empty">
              <span>Select a deck</span>
              <BenchPanelClose corner />
            </div>
          )}
        </aside>
      </div>
    </BenchPanelProvider>
  );
}

function DeckPanel({ deck, onChanged }: { deck: AdminDeck; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const listed = deck.visibility === "public" || deck.visibility === "university" || deck.visibility == null;

  async function send(init: RequestInit) {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/decks/${deck.id}`, init);
      setConfirming(false);
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <b className="dh-bench-panel__title">Deck</b>
        <span className="dh-spacer" />
        {listed ? (
          <Link
            className="dh-bench-iconbtn"
            href={`/community?deck=${encodeURIComponent(deck.id)}`}
            aria-label="Open in Community"
            title="Open in Community"
          >
            <i className="ri-external-link-line" aria-hidden />
          </Link>
        ) : null}
        <BenchPanelClose />
      </div>
      <div className="dh-panel__body dh-community-panel__body">
        <div className="dh-community-panel__intro">
          <h2 className="dh-community-panel__title">
            {deck.title}
            {deck.verified_at ? <VerifiedMark /> : null}
          </h2>
          {deck.description ? <p className="dh-community-panel__desc">{deck.description}</p> : null}
        </div>
        <div className="dh-community-stats">
          <div>
            <b>{deck.card_count.toLocaleString("en-US")}</b>
            <span>Cards</span>
          </div>
          <div>
            <b>{deck.subscriber_count.toLocaleString("en-US")}</b>
            <span>Learners</span>
          </div>
          <div>
            <b>{deck.rating_count ? Number(deck.avg_rating ?? 0).toFixed(1) : "–"}</b>
            <span>{deck.rating_count ? countLabel(deck.rating_count, "rating") : "No ratings"}</span>
          </div>
        </div>
        <PanelSection label="Listing">
          <Facts
            rows={[
              ["Publisher", deck.author ? `@${deck.author}` : <code key="id">{deck.publisher_id}</code>],
              ["Visibility", VISIBILITY_LABELS[deck.visibility ?? "public"]],
              ["Published", fullDate(deck.published_at)],
              ["Updated", deck.content_updated_at ? fullDate(deck.content_updated_at) : null],
              ["Verified", deck.verified_at ? fullDate(deck.verified_at) : "No"],
              ["Open reports", deck.open_reports.toLocaleString("en-US")],
              ["Deck id", <code key="deck">{deck.id}</code>],
            ]}
          />
        </PanelSection>
        {error && !confirming ? <p className="dh-admin-error" role="alert">{error}</p> : null}
      </div>
      <div className="dh-panel__foot dh-community-foot">
        <button
          type="button"
          className="btn btn-ghost dh-bench-danger"
          disabled={busy}
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
        >
          Remove
        </button>
        <span className="dh-spacer" />
        <button
          type="button"
          className={`btn ${deck.verified_at ? "btn-secondary" : "btn-primary"}`}
          disabled={busy}
          onClick={() => void send({ method: "PATCH", body: JSON.stringify({ verified: !deck.verified_at }) })}
        >
          {deck.verified_at ? "Remove verification" : "Verify"}
        </button>
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Remove “${deck.title}” from Community?`}
        confirmLabel="Remove"
        danger
        busy={busy}
        error={error}
        onConfirm={() => void send({ method: "DELETE" })}
        onCancel={() => setConfirming(false)}
      >
        {deck.subscriber_count > 0
          ? `${learnerLabel(deck.subscriber_count)} added it. They keep their copy but stop getting updates. `
          : ""}
        The publisher keeps their own deck. This can&apos;t be undone.
      </ConfirmDialog>
    </>
  );
}
