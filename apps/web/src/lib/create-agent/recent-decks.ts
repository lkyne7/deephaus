import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * When a deck was last worked on in Create (`create_recents`), which is its
 * place in the sidebar's Recents. Only a request or an edit counts: opening a
 * deck, or the work carrying on by itself, leaves it where it is.
 *
 * Neither function throws: a deck's place in a list never stops the work.
 */

/** The person just asked for something in this deck, or edited it. */
export async function markDeckWorkedOn(db: SupabaseClient, userId: string, deckId: string): Promise<void> {
  const { error } = await db
    .from("create_recents")
    .upsert({ project_id: deckId, user_id: userId, last_active_at: new Date().toISOString() });
  if (error) console.error("[create-recents] could not mark the deck", error.message);
}

/**
 * A card run started in this deck. The app marked the deck when the run was
 * asked for, which can be long before it starts (a file is read first, one
 * source follows another), so this only lists a deck that isn't listed yet.
 */
export async function listDeckWithRun(db: SupabaseClient, userId: string, deckId: string): Promise<void> {
  const { error } = await db
    .from("create_recents")
    .upsert(
      { project_id: deckId, user_id: userId, last_active_at: new Date().toISOString() },
      { onConflict: "project_id", ignoreDuplicates: true },
    );
  if (error) console.error("[create-recents] could not list the deck", error.message);
}
