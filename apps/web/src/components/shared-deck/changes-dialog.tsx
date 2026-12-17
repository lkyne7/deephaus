"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { AnimatedModal } from "@/components/motion/animated-modal";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import {
  fetchJson,
  sendSuggestion,
  sharedKeys,
  SUGGESTION_KIND_LABELS,
  type PendingEdit,
  type SuggestionKind,
} from "@/lib/community/shared-client";
import { CardChange, cardQuestion } from "./card-change";
import "./shared-deck.css";

const SUGGESTION_KIND_OPTIONS = Object.entries(SUGGESTION_KIND_LABELS).map(([value, label]) => ({ value, label }));

type Draft = { include: boolean; kind: SuggestionKind; reason: string; source: string };

/**
 * The Changes dialog: the shared cards someone changed in their copy, each
 * with a kind and a reason. A learner sends them as a suggestion; a
 * maintainer publishes them. Cards they untick stay their own version.
 */
export function ChangesDialog({
  publicationId,
  deckTitle,
  publish,
  onClose,
  onDone,
}: {
  publicationId: string;
  deckTitle: string;
  /** True for a maintainer: the changes are published, not suggested. */
  publish: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { data, error: loadError } = useSWR<{ edits: PendingEdit[] }>(sharedKeys.pending(publicationId), fetchJson);
  const edits = data?.edits ?? [];
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loaded = data?.edits;
  useEffect(() => {
    if (!loaded) return;
    setDrafts((current) => {
      const missing = loaded.filter((edit) => !current[edit.source_card_id]);
      if (missing.length === 0) return current;
      const next = { ...current };
      for (const edit of missing) next[edit.source_card_id] = { include: true, kind: "other", reason: "", source: "" };
      return next;
    });
  }, [loaded]);

  const chosen = edits.filter((edit) => drafts[edit.source_card_id]?.include !== false);
  const verb = publish ? "Publish" : "Suggest";
  const label = `${verb} ${chosen.length} change${chosen.length === 1 ? "" : "s"}`;

  const update = (id: string, patch: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));

  async function submit() {
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await sendSuggestion(publicationId, {
        publish,
        note: note.trim() || null,
        items: chosen.map((edit) => {
          const draft = drafts[edit.source_card_id];
          return {
            op: "edit" as const,
            source_card_id: edit.source_card_id,
            kind: draft?.kind ?? "other",
            reason: draft?.reason.trim() || null,
            source_url: draft?.source.trim() || null,
          };
        }),
      });
      onDone(
        publish && result.status === "open"
          ? "This deck asks a second maintainer to review maintainers' changes. They're in the Suggestions tab."
          : publish
          ? `Published ${chosen.length} change${chosen.length === 1 ? "" : "s"}. Learners' copies update in a moment.`
          : `Sent ${chosen.length} change${chosen.length === 1 ? "" : "s"} to the maintainers. You'll hear when they review it.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : `Could not ${verb.toLowerCase()}`);
      setBusy(false);
    }
  }

  return (
    <AnimatedModal
      title={publish ? "Publish your changes" : "Suggest changes to the deck"}
      subtitle={
        publish
          ? `${deckTitle}. Every copy gets these, and you can undo them from History.`
          : `${deckTitle}. Maintainers review each change. Until then, your edits stay in your copy as they are.`
      }
      onClose={busy ? () => undefined : onClose}
      maxWidth={720}
      closeOnEscape
    >
      <div className="dh-sd-dialog">
        {loadError ? <p className="dh-sd-error">{loadError.message}</p> : null}
        {data && edits.length === 0 ? (
          <p className="dh-sd-muted">
            None of your cards differ from the deck. Edit a card in this deck, then come back here.
          </p>
        ) : null}
        {edits.map((edit) => {
          const draft = drafts[edit.source_card_id] ?? { include: true, kind: "other", reason: "", source: "" };
          return (
            <div key={edit.source_card_id} className={`dh-sd-change${draft.include ? "" : " dh-sd-change--off"}`}>
              <label className="dh-sd-change__head">
                <input
                  type="checkbox"
                  checked={draft.include}
                  onChange={(e) => update(edit.source_card_id, { include: e.target.checked })}
                  aria-label={`Include "${cardQuestion(edit.local)}"`}
                />
                <span className="dh-sd-change__title">{cardQuestion(edit.local)}</span>
                {draft.include ? (
                  <UntitledMenuSelect
                    className="dh-sd-menu-select"
                    value={draft.kind}
                    options={SUGGESTION_KIND_OPTIONS}
                    onChange={(value) => update(edit.source_card_id, { kind: value as SuggestionKind })}
                    aria-label="Kind of change"
                    align="end"
                    menuWidth={220}
                  />
                ) : (
                  <span className="dh-sd-badge dh-sd-badge--mine">Stays your version</span>
                )}
              </label>
              <CardChange before={edit.base} after={edit.local} />
              {draft.include ? (
                <>
                  <input
                    className="dh-sd-input"
                    value={draft.reason}
                    maxLength={1000}
                    onChange={(e) => update(edit.source_card_id, { reason: e.target.value })}
                    placeholder={publish ? "Why (optional, shown in History)" : "Why this helps (optional, but it speeds up review)"}
                    aria-label="Why this change"
                  />
                  <input
                    className="dh-sd-input"
                    value={draft.source}
                    maxLength={500}
                    onChange={(e) => update(edit.source_card_id, { source: e.target.value })}
                    placeholder="Source, such as a textbook chapter or a link (optional)"
                    aria-label="Source"
                  />
                </>
              ) : null}
            </div>
          );
        })}
        {edits.length > 0 ? (
          <textarea
            className="dh-sd-textarea"
            rows={2}
            value={note}
            maxLength={1000}
            onChange={(e) => setNote(e.target.value)}
            placeholder={publish ? "What changed, for everyone's What's new" : "Note for the maintainers (optional)"}
            aria-label={publish ? "What changed" : "Note for the maintainers"}
          />
        ) : null}
        {error ? (
          <p className="dh-sd-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="dh-sd-foot" style={{ marginTop: 12 }}>
        <span className="dh-sd-quiet">
          {publish ? "Copies update within a minute." : "You're credited on accepted changes."}
        </span>
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={submit} disabled={busy || chosen.length === 0}>
          {busy ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
          {label}
        </button>
      </div>
    </AnimatedModal>
  );
}
