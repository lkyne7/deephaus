import type { SupabaseClient } from "@supabase/supabase-js";
import type { PublicationCardContent } from "./types";

/**
 * Card images live in the author's own storage folder, and that folder goes
 * when the author deletes the source or the card. A published deck keeps its
 * own copy of every image it uses, under `community/<publication id>/`, so
 * learners' cards keep working whatever the author does with their deck.
 */
export const SHARED_MEDIA_BUCKET = "card-media";

/** Copies the images a set of cards uses into the deck's folder and points the cards at the copies. */
export type SharedMediaCopier = {
  share<T extends PublicationCardContent>(publisherId: string, publicationId: string, cards: T[]): Promise<T[]>;
};

const TEXT_FIELDS = ["front", "back", "cloze_text", "extra"] as const;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The storage path inside the deck's folder for one of the author's paths. */
export function sharedMediaPath(publisherId: string, publicationId: string, authorPath: string): string {
  return `community/${publicationId}/${authorPath.slice(publisherId.length + 1)}`;
}

/** Every path under the author's folder that these cards point to, through public URLs. */
export function findAuthorMedia(cards: PublicationCardContent[], publicPrefix: string, publisherId: string): string[] {
  const pattern = new RegExp(`${escapeRegExp(publicPrefix)}(${escapeRegExp(publisherId)}/[^"'\\s)<>?#]+)`, "g");
  const paths = new Set<string>();
  for (const card of cards) {
    const texts = [...TEXT_FIELDS.map((field) => card[field] ?? ""), JSON.stringify(card.occlusion_data ?? null)];
    for (const text of texts) for (const match of text.matchAll(pattern)) paths.add(match[1]);
  }
  return [...paths];
}

/** Point the cards at the deck's copies of the paths in `copied`. Cards are not changed in place. */
export function rewriteMedia<T extends PublicationCardContent>(
  cards: T[],
  publicPrefix: string,
  publisherId: string,
  publicationId: string,
  copied: ReadonlySet<string>,
): T[] {
  if (copied.size === 0) return cards;
  const pattern = new RegExp(`${escapeRegExp(publicPrefix)}(${escapeRegExp(publisherId)}/[^"'\\s)<>?#]+)`, "g");
  const swap = (text: string) =>
    text.replace(pattern, (whole, path: string) =>
      copied.has(path) ? `${publicPrefix}${sharedMediaPath(publisherId, publicationId, path)}` : whole,
    );
  return cards.map((card) => {
    const next = { ...card };
    for (const field of TEXT_FIELDS) {
      const value = card[field];
      if (typeof value === "string") next[field] = swap(value);
    }
    if (card.occlusion_data != null) next.occlusion_data = JSON.parse(swap(JSON.stringify(card.occlusion_data)));
    return next;
  });
}

/**
 * A card with the deck's copies of its images named as the author's originals.
 * The author's own card and the published card point at different copies of
 * one image; read this way, two cards that differ only in that say the same.
 */
export function withAuthorMedia<T extends PublicationCardContent>(
  card: T,
  publisherId: string,
  publicationId: string,
  bucket = SHARED_MEDIA_BUCKET,
): T {
  const shared = `${bucket}/community/${publicationId}/`;
  const own = `${bucket}/${publisherId}/`;
  const swap = (text: string) => text.split(shared).join(own);
  const next = { ...card };
  for (const field of TEXT_FIELDS) {
    const value = card[field];
    if (typeof value === "string") next[field] = swap(value);
  }
  if (card.occlusion_data != null) next.occlusion_data = JSON.parse(swap(JSON.stringify(card.occlusion_data)));
  return next;
}

/**
 * Copies with the storage API. Needs a service-role client: the deck's folder
 * isn't the author's to write. A copy that fails leaves that image pointing at
 * the author's folder, as before, rather than failing the publish.
 */
export function storageMediaCopier(service: SupabaseClient, bucket = SHARED_MEDIA_BUCKET): SharedMediaCopier {
  const marker = "__dekki_prefix__";
  const publicPrefix = service.storage.from(bucket).getPublicUrl(marker).data.publicUrl.replace(marker, "");
  return {
    async share(publisherId, publicationId, cards) {
      const paths = findAuthorMedia(cards, publicPrefix, publisherId);
      const copied = new Set<string>();
      for (const path of paths) {
        const target = sharedMediaPath(publisherId, publicationId, path);
        const { error } = await service.storage.from(bucket).copy(path, target);
        // Already copied by an earlier publish.
        if (!error || /exist/i.test(error.message)) copied.add(path);
        else console.warn("[community] could not copy card image", { path, error: error.message });
      }
      return rewriteMedia(cards, publicPrefix, publisherId, publicationId, copied);
    },
  };
}
