"use client";

import { useState, type ReactNode } from "react";
import useSWR from "swr";
import { shortReviewedDate } from "@/lib/decks/deck-list";
import {
  FLAG_REASON_LABELS,
  fetchJson,
  resolveFlags,
  sharingKeys,
  type FlagGroup,
  type FlagReason,
} from "@/lib/community/shared-client";
import { plainText } from "@/lib/community/text-diff";
import { cardQuestion } from "./card-change";
import "./shared-deck.css";

function reasonLine(group: FlagGroup) {
  return (Object.entries(group.reasons) as Array<[FlagReason, number]>)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${FLAG_REASON_LABELS[reason]}${count > 1 ? ` ×${count}` : ""}`)
    .join(" · ");
}

/**
 * Cards learners flagged, most flagged first, for maintainers. A fix that's
 * published closes a card's flags by itself; "Looks fine" closes them by hand.
 */
export function FlagsBench({
  publicationId,
  filters,
  onDiscuss,
}: {
  publicationId: string;
  filters: ReactNode;
  onDiscuss: (sourceCardId: string, question: string) => void;
}) {
  const { data, mutate } = useSWR<{ groups: FlagGroup[] }>(sharingKeys.flags(publicationId), fetchJson);
  const groups = data?.groups ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = groups.find((g) => g.source_card_id === selectedId) ?? groups[0] ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = async (group: FlagGroup) => {
    setBusy(true);
    setError(null);
    try {
      await resolveFlags(publicationId, [group.source_card_id]);
      setSelectedId(null);
      await mutate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not close the flags");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dh-bench">
      <section className="dh-bench-main" aria-label="Flagged cards">
        <div className="dh-bench-top">{filters}</div>
        <div className="dh-bench-list" role="listbox" aria-label="Flagged cards">
          {data && groups.length === 0 ? (
            <div className="dh-empty">
              <h2>No flags</h2>
              <p>When learners flag a card while studying, it shows up here.</p>
            </div>
          ) : null}
          {groups.map((group) => (
            <button
              key={group.source_card_id}
              type="button"
              role="option"
              aria-selected={selected?.source_card_id === group.source_card_id}
              className="dh-sd-row"
              onClick={() => setSelectedId(group.source_card_id)}
            >
              <span className="dh-sd-avatar" aria-hidden>
                <i className="ri-flag-line" />
              </span>
              <span className="dh-sd-row__body">
                <span className="dh-sd-row__title">{group.card ? cardQuestion(group.card) : "A card no longer in the deck"}</span>
                <span className="dh-sd-row__line">{reasonLine(group)}</span>
                <span className="dh-sd-row__meta">Latest {shortReviewedDate(group.latest)}</span>
              </span>
              <span className="dh-sd-badge dh-sd-badge--mine">
                {group.count} {group.count === 1 ? "learner" : "learners"}
              </span>
            </button>
          ))}
        </div>
      </section>
      <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Flagged card">
        {selected ? (
          <>
            <div className="dh-panel__head dh-bench-panel__head">
              <b className="dh-bench-panel__title">Flagged by {selected.count} {selected.count === 1 ? "learner" : "learners"}</b>
            </div>
            <div className="dh-panel__body" style={{ display: "flex", flexDirection: "column", gap: 14, overflow: "auto" }}>
              {selected.card ? (
                <div className="dh-sd-diff">
                  <div className="dh-sd-diff__text dh-sd-diff__text--q">{cardQuestion(selected.card)}</div>
                  {selected.card.back ? <div className="dh-sd-diff__text">{plainText(selected.card.back)}</div> : null}
                  {selected.card.extra ? (
                    <div className="dh-sd-diff__text" style={{ color: "var(--fg-tertiary)" }}>
                      {plainText(selected.card.extra)}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="dh-sd-tags">
                {(Object.entries(selected.reasons) as Array<[FlagReason, number]>).map(([reason, count]) => (
                  <span key={reason} className="dh-pill">
                    {FLAG_REASON_LABELS[reason]} {count}
                  </span>
                ))}
              </div>
              {selected.notes.map((note, index) => (
                <p key={index} className="dh-sd-serif" style={{ fontSize: 15 }}>
                  &ldquo;{note}&rdquo;
                </p>
              ))}
              <p className="dh-sd-quiet">
                Publishing a fix to this card closes these flags. To fix it yourself, edit it in your copy and publish.
              </p>
              {error ? <p className="dh-sd-error">{error}</p> : null}
            </div>
            <div className="dh-panel__foot dh-bench-panel__foot" style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => close(selected)}>
                Looks fine, close
              </button>
              <span className="dh-spacer" />
              {selected.card ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onDiscuss(selected.source_card_id, cardQuestion(selected.card))}
                >
                  Discuss
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <div className="dh-bench-panel__empty">Choose a card to see its flags.</div>
        )}
      </aside>
    </div>
  );
}
