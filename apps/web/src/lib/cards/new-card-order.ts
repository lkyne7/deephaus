import type { SupabaseClient } from "@supabase/supabase-js";
import type { CardPosition, NewCardMove, NewCardMoveResult, NewCardMoveToday } from "@deephaus/shared";
import { CardBatchError } from "@/lib/cards/batch";
import { resolveEffectiveDeckSettings, settingsFromRecord } from "@/lib/fsrs/settings";
import { loadGlobalStudySettings } from "@/lib/fsrs/user-study-settings";
import { startOfStudyDayIso } from "@/lib/study/day-start";
import { fetchStudyDeckSummaries } from "@/lib/study/deck-summaries";

type MoveRow = {
  moved: number;
  suspended: number;
  studied: number;
  previous: CardPosition[];
  /** Per deck, the moved cards that can come up now and their unstudied gaps. */
  decks: Array<{ id: string; cards: number; gaps: number }>;
};

/** Put the unstudied cards among `cardIds` first or last in their decks' line (see move_new_cards). */
export async function moveNewCards(
  supabase: SupabaseClient,
  userId: string,
  cardIds: string[],
  move: NewCardMove,
): Promise<NewCardMoveResult> {
  const { data, error } = await supabase.rpc("move_new_cards", {
    p_user_id: userId,
    p_card_ids: cardIds,
    p_first: move === "study_first",
  });
  if (error) throw new CardBatchError(error.message, 500);
  const row = data as MoveRow;
  if (row.moved + row.studied === 0) throw new CardBatchError("No matching cards", 404);
  const deck = row.decks.length === 1 ? row.decks[0]! : null;
  return {
    moved: row.moved,
    suspended: row.suspended,
    studied: row.studied,
    previous: row.previous,
    // The cards have moved whatever happens here, so a failed count only leaves the offer out.
    today:
      deck && move === "study_first"
        ? await deckToday(supabase, userId, deck).catch(() => null)
        : null,
  };
}

async function deckToday(
  supabase: SupabaseClient,
  userId: string,
  deck: MoveRow["decks"][number],
): Promise<NewCardMoveToday | null> {
  const [{ data: project }, global] = await Promise.all([
    supabase
      .from("projects")
      .select("name, deck_name, settings")
      .eq("id", deck.id)
      .eq("user_id", userId)
      .maybeSingle(),
    loadGlobalStudySettings(supabase, userId),
  ]);
  if (!project) return null;
  const settings = resolveEffectiveDeckSettings(settingsFromRecord(project.settings), global);
  const dayStart = startOfStudyDayIso(new Date(), global.dayStartHour, global.timezone);
  const summary = (await fetchStudyDeckSummaries(supabase, userId, dayStart, [deck.id]))?.[0];
  if (!summary) return null;
  return {
    deck_id: deck.id,
    title: (project.deck_name as string | null) || (project.name as string),
    new_today: summary.new_studied_today,
    new_limit: settings.newCardsPerDay,
    needed: settings.reviewOrder.spaceOutSiblings ? deck.cards : deck.gaps,
  };
}

/** Put cards back where a move took them from. */
export async function restoreCardPositions(
  supabase: SupabaseClient,
  userId: string,
  positions: CardPosition[],
): Promise<number> {
  const { data, error } = await supabase.rpc("restore_card_positions", {
    p_user_id: userId,
    p_positions: positions,
  });
  if (error) throw new CardBatchError(error.message, 500);
  return Number(data ?? 0);
}
