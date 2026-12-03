import { useEffect, useState, type RefObject } from "react";

/** Scrolled past this, the bench head shrinks. */
const COLLAPSE_AFTER = 24;
/** Back to the top (or near it), the head grows again. */
const EXPAND_AT = 4;
/**
 * The list must overflow by more than this before collapsing. Folding the
 * title row away makes the list about 75px taller, which takes the same amount
 * off how far it can scroll; a list that barely overflows would be pulled back
 * to the top by the browser and open the head again, flickering.
 */
const MIN_OVERFLOW = 120;
/** Collapsed with less overflow than this (filters shortened the list), expand. */
const KEEP_OVERFLOW = 16;

/**
 * Whether a bench page's head should fold its title row away (keeping search
 * and filters), because the list under it has been scrolled down.
 * Hysteresis between the two thresholds keeps it from toggling while scrolling
 * slowly near the top.
 */
export function useCollapsingHead(listRef: RefObject<HTMLElement | null>): boolean {
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const top = list.scrollTop;
      const overflow = list.scrollHeight - list.clientHeight;
      setCollapsed((current) =>
        current
          ? !(top <= EXPAND_AT || overflow < KEEP_OVERFLOW)
          : top > COLLAPSE_AFTER && overflow > MIN_OVERFLOW,
      );
    };
    update();
    list.addEventListener("scroll", update, { passive: true });
    return () => list.removeEventListener("scroll", update);
  }, [listRef]);

  return collapsed;
}
