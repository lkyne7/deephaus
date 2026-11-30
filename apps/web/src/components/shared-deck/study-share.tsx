"use client";

import { useState } from "react";
import useSWR from "swr";
import { AnimatedModal } from "@/components/motion/animated-modal";
import {
  FLAG_REASON_LABELS,
  fetchJson,
  flagMyCard,
  sharedKeys,
  sharingKeys,
  type CardShare,
  type DeckShareState,
  type FlagReason,
} from "@/lib/community/shared-client";
import { plainText } from "@/lib/community/text-diff";
import "./shared-deck.css";

/** Whether a deck is shared, so study can offer Flag and Discuss. One request per deck. */
export function useDeckShared(deckId: string | null | undefined): boolean {
  const { data } = useSWR<DeckShareState>(deckId ? sharedKeys.byDeck(deckId) : null, fetchJson, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  return Boolean(data?.publicationId);
}

/** Where to discuss one of the viewer's own cards: its shared deck's Discussions, on that card. */
export async function discussHref(localCardId: string, question: string | null): Promise<string | null> {
  const shared = await fetchJson<CardShare>(sharingKeys.card(localCardId)).catch(() => null);
  if (!shared?.publicationId || !shared.sourceCardId) return null;
  const params = new URLSearchParams({ tab: "discussions", card: shared.sourceCardId });
  const q = plainText(question).slice(0, 160);
  if (q) params.set("q", q);
  return `/shared/${shared.publicationId}?${params}`;
}

const REASONS: FlagReason[] = ["wrong", "unclear", "duplicate", "outdated", "other"];

/** Flag the card being studied: what's wrong, and a note for the maintainers. */
export function FlagCardDialog({ cardId, onClose }: { cardId: string; onClose: () => void }) {
  const [reason, setReason] = useState<FlagReason>("wrong");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await flagMyCard(cardId, reason, note.trim() || null);
      setDone(result.openFlags);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not flag the card");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatedModal
      title={done === null ? "What's wrong with this card?" : "Thanks, it's flagged"}
      subtitle={
        done === null
          ? "Maintainers see flags next to the card. A fix they publish reaches your copy too."
          : done > 1
            ? `${done} learners have flagged this card. The maintainers will take a look.`
            : "The maintainers will take a look."
      }
      onClose={busy ? () => undefined : onClose}
      maxWidth={460}
      closeOnEscape
    >
      {done === null ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }} role="group" aria-label="What's wrong">
            {REASONS.map((value) => (
              <button
                key={value}
                type="button"
                className="dh-filter"
                aria-pressed={reason === value}
                onClick={() => setReason(value)}
              >
                {FLAG_REASON_LABELS[value]}
              </button>
            ))}
          </div>
          <textarea
            className="dh-sd-textarea"
            rows={3}
            value={note}
            maxLength={1000}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What should it say? (optional)"
            aria-label="Note for the maintainers"
          />
          {error ? <p className="dh-sd-error">{error}</p> : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={send} disabled={busy}>
              Send flag
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" className="btn btn-primary" onClick={onClose} autoFocus>
            Done
          </button>
        </div>
      )}
    </AnimatedModal>
  );
}
