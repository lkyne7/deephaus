import { MAX_SESSION_NEW_LIMIT } from "./study-finish.js";

/**
 * Moving unstudied cards within their deck's line: "Study first" and "Study
 * last" on the Cards page, the phone and offline. Studied cards come back when
 * they are due, so the line does not apply to them and they are left alone.
 */
export type NewCardMove = "study_first" | "study_last";

export const NEW_CARD_MOVE_LABELS: Record<NewCardMove, string> = {
  study_first: "Study first",
  study_last: "Study last",
};

export function isNewCardMove(value: unknown): value is NewCardMove {
  return value === "study_first" || value === "study_last";
}

/** Cards one move takes. They keep their order among themselves, so it is one request, not several. */
export const MAX_NEW_CARD_MOVE = 10_000;

/** A card's place in its deck before a move, to put it back. */
export type CardPosition = { id: string; sort_order: number };

export type NewCardMoveResult = {
  /** Unstudied cards moved, and how many of those are suspended (they wait until resumed). */
  moved: number;
  suspended: number;
  /** Cards left alone because they have been studied. */
  studied: number;
  /** Where the moved cards were. */
  previous: CardPosition[];
  /** Today in the cards' deck after a move to the front; null when they are in several decks. */
  today: NewCardMoveToday | null;
};

export type NewCardMoveToday = {
  deck_id: string;
  title: string;
  /** New cards studied today, and the deck's daily limit. */
  new_today: number;
  new_limit: number;
  /** What the moved cards take of the limit: one each, or one per gap when gaps are not spaced out. */
  needed: number;
};

export type NewCardMoveNotice = {
  message: string;
  /** Offered when the cards moved to the front of one deck. */
  study: { label: string; deckId: string; newLimit?: number } | null;
};

const cards = (count: number) => `${count.toLocaleString("en-US")} card${count === 1 ? "" : "s"}`;

/** What to say after a move, and the study session it can offer. */
export function newCardMoveNotice(move: NewCardMove, result: NewCardMoveResult): NewCardMoveNotice {
  if (result.moved === 0) {
    return {
      message:
        result.studied === 1
          ? "You've already studied this card. It comes back when it's due."
          : "You've already studied these cards. They come back when they're due.",
      study: null,
    };
  }
  const ready = result.moved - result.suspended;
  const parts: string[] = [];
  let study: NewCardMoveNotice["study"] = null;
  if (move === "study_last") {
    parts.push(`${cards(result.moved)} will come after your other new cards.`);
  } else if (ready > 0) {
    parts.push(`${cards(ready)} will be your next new card${ready === 1 ? "" : "s"}.`);
    const today = result.today;
    if (today) {
      const room = Math.max(0, today.new_limit - today.new_today);
      if (today.needed <= room) {
        study = { label: "Study now", deckId: today.deck_id };
      } else {
        parts.push(
          room === 0
            ? "You've reached today's new card limit."
            : `Today's limit has room for ${room.toLocaleString("en-US")}.`,
        );
        study = {
          label: ready === 1 ? "Study it today" : "Study them all today",
          deckId: today.deck_id,
          newLimit: Math.min(MAX_SESSION_NEW_LIMIT, today.new_today + today.needed),
        };
      }
    }
  }
  if (result.suspended > 0) {
    parts.push(
      ready === 0 && move === "study_first"
        ? `${cards(result.suspended)} moved to the front, but won't come up while suspended.`
        : `${result.suspended.toLocaleString("en-US")} won't come up while suspended.`,
    );
  }
  if (result.studied > 0) {
    parts.push(`${result.studied.toLocaleString("en-US")} already studied, so not moved.`);
  }
  return { message: parts.join(" "), study };
}
