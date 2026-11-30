"use client";

import type { ReactNode } from "react";
import { diffWords, plainText } from "@/lib/community/text-diff";
import type { PublicationCardContent } from "@/lib/community/types";

const TEXT_FIELDS = [
  { key: "front", label: "Front" },
  { key: "cloze_text", label: "Text" },
  { key: "back", label: "Back" },
  { key: "extra", label: "Extra" },
] as const;

/** The line that names a card: its question, or its cloze text. */
export function cardQuestion(card: PublicationCardContent | null | undefined): string {
  if (!card) return "";
  return plainText(card.front) || plainText(card.cloze_text) || plainText(card.back) || "Untitled card";
}

function Diff({ before, after }: { before: string; after: string }) {
  return (
    <>
      {diffWords(before, after).map((part, index) =>
        part.kind === "same" ? (
          <span key={index}>{part.text}</span>
        ) : part.kind === "ins" ? (
          <ins key={index} className="dh-sd-ins">
            {part.text}
          </ins>
        ) : (
          <del key={index} className="dh-sd-del">
            {part.text}
          </del>
        ),
      )}
    </>
  );
}

function sameTags(a: string[] | undefined, b: string[] | undefined) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/**
 * One card's change: fields that changed show what was removed and added;
 * the question is shown as context when it didn't change. An added card shows
 * its fields; a removed one, its question struck through.
 */
export function CardChange({
  before,
  after,
  head,
  footer,
}: {
  before: PublicationCardContent | null;
  after: PublicationCardContent | null;
  head?: ReactNode;
  footer?: ReactNode;
}) {
  const rows: ReactNode[] = [];
  if (!after && before) {
    rows.push(
      <div key="gone" className="dh-sd-diff__text dh-sd-diff__text--q">
        <del className="dh-sd-del">{cardQuestion(before)}</del>
      </div>,
    );
  } else if (after) {
    for (const { key, label } of TEXT_FIELDS) {
      const was = plainText(before?.[key]);
      const now = plainText(after[key]);
      if (!was && !now) continue;
      const changed = was !== now;
      const isQuestion = key === "front" || key === "cloze_text";
      if (!changed && !isQuestion) continue;
      rows.push(
        <div key={key} className="dh-sd-diff__field">
          <span className="dh-sd-diff__label">
            {label}
            {!changed && before ? " · unchanged" : ""}
          </span>
          <div className={`dh-sd-diff__text${isQuestion ? " dh-sd-diff__text--q" : ""}`}>
            {before && changed ? <Diff before={was} after={now} /> : now}
          </div>
        </div>,
      );
    }
    if (before && !sameTags(before.tags, after.tags)) {
      const was = new Set(before.tags ?? []);
      const now = new Set(after.tags ?? []);
      rows.push(
        <div key="tags" className="dh-sd-diff__field">
          <span className="dh-sd-diff__label">Tags</span>
          <div className="dh-sd-tags">
            {[...now].filter((tag) => !was.has(tag)).map((tag) => (
              <span key={`+${tag}`} className="dh-pill dh-pill--accent">
                + {tag}
              </span>
            ))}
            {[...was].filter((tag) => !now.has(tag)).map((tag) => (
              <span key={`-${tag}`} className="dh-pill">
                <del>{tag}</del>
              </span>
            ))}
          </div>
        </div>,
      );
    }
    if (before && JSON.stringify(before.occlusion_data ?? null) !== JSON.stringify(after.occlusion_data ?? null)) {
      rows.push(
        <span key="occlusion" className="dh-sd-quiet">
          The image&apos;s hidden regions changed.
        </span>,
      );
    }
  }
  return (
    <div className="dh-sd-diff">
      {head ? <div className="dh-sd-diff__head">{head}</div> : null}
      {rows}
      {footer}
    </div>
  );
}
