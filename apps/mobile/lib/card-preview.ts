import { stripCardMedia, stripMarkdownLinks } from "@deephaus/shared";

/** One-line preview of card text: media tags flattened, links as their text, bold markers removed. */
export function plainCardText(text: string | null | undefined): string {
  return stripMarkdownLinks(stripCardMedia(text)).replace(/\*\*([^*]+)\*\*/g, "$1");
}
