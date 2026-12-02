import { extractCardMediaUrls, isAllowedImageSrc } from "./card-content.js";

/** Public bucket for card images embedded in field markdown. */
export const CARD_MEDIA_BUCKET = "card-media";

/** The surface an image is shown on. Kept for callers; every surface gets the stored file. */
export type CardMediaDisplaySize = "thumb" | "browse" | "study" | "preview";

const OBJECT_PUBLIC_RE =
  /^(https?:\/\/[^/]+)\/storage\/v1\/object\/public\/card-media\/(.+)$/i;

const RENDER_PUBLIC_RE =
  /^(https?:\/\/[^/]+)\/storage\/v1\/render\/image\/public\/card-media\/([^?]+)/i;

/** True when `src` points at our public card-media bucket (object or render URL). */
export function isSupabaseCardMediaUrl(src: string): boolean {
  const trimmed = src.trim();
  return OBJECT_PUBLIC_RE.test(trimmed) || RENDER_PUBLIC_RE.test(trimmed);
}

/**
 * True when `src` is a card-media object or render URL on exactly the Supabase
 * project at `supabaseUrl` (normally `NEXT_PUBLIC_SUPABASE_URL`). Unlike
 * {@link isSupabaseCardMediaUrl}, which accepts the path shape on any host, this
 * is safe to use before fetching `src` on the server. Returns false when
 * `supabaseUrl` is missing or invalid.
 */
export function isCardMediaUrlOnOrigin(
  src: string,
  supabaseUrl: string | null | undefined,
): boolean {
  if (!supabaseUrl) return false;
  let allowed: URL;
  let candidate: URL;
  try {
    allowed = new URL(supabaseUrl);
    candidate = new URL(src.trim());
  } catch {
    return false;
  }
  if (candidate.protocol !== "https:" && candidate.protocol !== "http:") return false;
  if (candidate.username || candidate.password) return false;
  if (candidate.origin !== allowed.origin) return false;
  // Match against the parsed URL so dot segments cannot climb out of the bucket path.
  return isSupabaseCardMediaUrl(candidate.href);
}

/**
 * The address to show a card image from: the stored file itself.
 *
 * Images used to be requested through Storage's resizing service
 * (`/render/image/…`). That service is billed per distinct image resized in a
 * month, with 100 included, and once the allowance is used it refuses every
 * request. One imported deck can hold tens of thousands of images, so studying
 * it used the allowance up and every card image on the site stopped loading
 * (December 2026). Stored files have no such limit and are cached for a year.
 *
 * A resizing address already saved in a card is turned back into the file's
 * address. Anything that is not a card-media address is returned unchanged
 * (external images, data URLs, and so on).
 */
export function cardMediaDisplayUrl(src: string): string {
  const trimmed = src.trim();
  if (!trimmed || !isAllowedImageSrc(trimmed)) return trimmed;

  const renderMatch = trimmed.match(RENDER_PUBLIC_RE);
  if (renderMatch) {
    const [, origin, objectPath] = renderMatch;
    return `${origin}/storage/v1/object/public/${CARD_MEDIA_BUCKET}/${objectPath}`;
  }
  return trimmed;
}

/** The address to show a card image from on a given surface. See {@link cardMediaDisplayUrl}. */
export function cardMediaDisplayUrlSized(
  src: string,
  // Kept so call sites say where the image goes; no surface gets a resized copy.
  _size: CardMediaDisplaySize,
): string {
  return cardMediaDisplayUrl(src);
}

/** Image addresses from card fields, as they should be shown. */
export function extractCardMediaDisplayUrls(
  size: CardMediaDisplaySize,
  ...fields: Array<string | null | undefined>
): string[] {
  return extractCardMediaUrls(...fields).map((url) => cardMediaDisplayUrlSized(url, size));
}
