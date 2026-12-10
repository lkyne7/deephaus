import { parseCardContent } from "@deephaus/shared";
import { useCallback, useMemo, useState } from "react";
import { countAskedClozes, countFormulaClozes } from "@/lib/cloze-segments";
import { splitMathBlocks } from "@/lib/math-svg";

/**
 * How many steps a one-by-one cloze card takes: one per asked deletion, in
 * reading order, counted over the parts RichCardContent draws.
 */
export function clozeStepCount(content: string | null | undefined, ord: number | null | undefined): number {
  if (!content || !ord || ord <= 0) return 0;
  let steps = 0;
  for (const segment of parseCardContent(content)) {
    if (segment.type !== "text" || !segment.value) continue;
    for (const part of splitMathBlocks(segment.value)) {
      steps += part.type === "text" ? countAskedClozes(part.value, ord) : countFormulaClozes(part.formula, ord);
    }
  }
  return steps;
}

type OneByOneCard = {
  queue_key: string;
  type: string;
  cloze_text: string | null;
  cloze_ord?: number | null;
  one_by_one?: boolean;
};

export type OneByOneReveal = {
  /** True while the card is uncovering its blanks one at a time. */
  stepping: boolean;
  /** Blanks shown so far. */
  shown: number;
  /** Blanks the asked deletion has on this card. */
  total: number;
  /** Show the next blank, and the answer once the last is shown. */
  revealNext: () => void;
  /** Show every blank and the answer. */
  revealAll: () => void;
};

/**
 * AnKing-style "One by one": the asked blanks of a cloze card come back in
 * turn, top to bottom, before the answer and grades. Mirrors the web's
 * useOneByOneReveal. Cards with fewer than two asked blanks reveal as usual.
 */
export function useOneByOneReveal(
  card: OneByOneCard | null | undefined,
  revealed: boolean,
  reveal: () => void,
  /** Called for each blank shown before the last (say, a haptic tick). */
  onStep?: () => void,
): OneByOneReveal {
  const key = card?.queue_key ?? "";
  const total = useMemo(
    () =>
      card && card.type === "cloze" && card.one_by_one
        ? clozeStepCount(card.cloze_text, card.cloze_ord)
        : 0,
    [card?.type, card?.one_by_one, card?.cloze_text, card?.cloze_ord],
  );
  // Kept per card, so the next card never opens with this one's blanks shown.
  const [progress, setProgress] = useState<{ key: string; shown: number }>({ key, shown: 0 });
  const shown = progress.key === key ? Math.min(progress.shown, Math.max(total - 1, 0)) : 0;
  const stepping = total > 1 && !revealed;

  const revealNext = useCallback(() => {
    if (!stepping || shown + 1 >= total) {
      reveal();
      return;
    }
    onStep?.();
    setProgress({ key, shown: shown + 1 });
  }, [stepping, shown, total, key, reveal, onStep]);

  return { stepping, shown, total, revealNext, revealAll: reveal };
}
