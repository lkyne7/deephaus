"use client";

import { useState, type ReactNode } from "react";
import useSWR from "swr";
import { shortReviewedDate } from "@/lib/decks/deck-list";
import {
  FLAG_REASON_LABELS,
  draftFixWithAi,
  fetchJson,
  publishFlagFix,
  resolveFlags,
  type DraftedFix,
  sharingKeys,
  type FlagGroup,
  type FlagReason,
} from "@/lib/community/shared-client";
import { plainText } from "@/lib/community/text-diff";
import { CardChange, cardQuestion } from "./card-change";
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
  const { data, error: loadError, mutate } = useSWR<{ groups: FlagGroup[] }>(sharingKeys.flags(publicationId), fetchJson);
  const groups = data?.groups ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = groups.find((g) => g.source_card_id === selectedId) ?? groups[0] ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafted, setDrafted] = useState<(DraftedFix & { sourceCardId: string }) | null>(null);
  const [summary, setSummary] = useState("");
  const draftFor = drafted && selected && drafted.sourceCardId === selected.source_card_id ? drafted : null;

  const draft = async (group: FlagGroup) => {
    setBusy(true);
    setError(null);
    try {
      const result = await draftFixWithAi(publicationId, group.source_card_id);
      setDrafted({ ...result, sourceCardId: group.source_card_id });
      setSummary(result.explanation.slice(0, 500));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not draft a fix");
    } finally {
      setBusy(false);
    }
  };

  const publishDraft = async () => {
    if (!draftFor?.draft) return;
    setBusy(true);
    setError(null);
    try {
      await publishFlagFix(publicationId, draftFor.sourceCardId, draftFor.draft, summary.trim() || null);
      setDrafted(null);
      setSelectedId(null);
      await mutate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not publish the fix");
    } finally {
      setBusy(false);
    }
  };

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
          {loadError ? (
            <p className="dh-sd-error" role="alert" style={{ padding: "12px 16px" }}>
              {loadError instanceof Error ? loadError.message : "Could not load the flags."}
            </p>
          ) : null}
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
              {draftFor ? (
                draftFor.draft ? (
                  <>
                    <CardChange
                      before={draftFor.current}
                      after={draftFor.draft}
                      head={
                        <span className="dh-pill dh-pill--accent">
                          <i className="ri-sparkling-line" aria-hidden />
                          AI draft
                        </span>
                      }
                    />
                    <textarea
                      className="dh-sd-textarea"
                      rows={2}
                      value={summary}
                      maxLength={500}
                      onChange={(e) => setSummary(e.target.value)}
                      aria-label="What changed"
                      placeholder="What changed, for the deck's history"
                    />
                    <p className="dh-sd-quiet">Check it before you publish: it goes to every copy, and closes these flags.</p>
                  </>
                ) : (
                  <p className="dh-sd-muted">The AI thinks the card is right as it is: {draftFor.explanation}</p>
                )
              ) : (
                <p className="dh-sd-quiet">
                  Publishing a fix to this card closes these flags. Fix it yourself in your copy, or draft one with AI.
                </p>
              )}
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
                  className="btn btn-ghost btn-sm"
                  onClick={() => onDiscuss(selected.source_card_id, cardQuestion(selected.card))}
                >
                  Discuss
                </button>
              ) : null}
              {draftFor?.draft ? (
                <>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setDrafted(null)}>
                    Discard
                  </button>
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={publishDraft}>
                    Publish fix
                  </button>
                </>
              ) : selected.card && (selected.card.type === "basic" || selected.card.type === "cloze") ? (
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => draft(selected)}>
                  <i className={busy ? "ri-loader-4-line icon-spin" : "ri-sparkling-line"} aria-hidden />
                  Draft a fix · 1 credit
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
