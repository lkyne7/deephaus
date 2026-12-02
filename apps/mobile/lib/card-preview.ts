import { stripCardMedia } from "@deephaus/shared";
import { inlineMarkupToPlainText } from "./inline-markup";

/** One-line preview of card text: media tags flattened, inline formatting removed. */
export function plainCardText(text: string | null | undefined): string {
  return inlineMarkupToPlainText(stripCardMedia(text));
}
