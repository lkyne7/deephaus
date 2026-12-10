import type { JSONContent } from "@tiptap/core";
import { generateHTML } from "@tiptap/core";
import { getSourceDocumentExtensions } from "../extensions/source-document.js";
import { sanitizeCardHtml } from "./sanitize.js";

export { emptySourceDoc, isEmptySourceDoc, sourceDocToPlainText } from "./source-doc-text.js";

// Built on first use: putting the editor's extensions together (the code
// highlighter's languages among them) is work no page should pay for by
// importing this file.
let extensions: ReturnType<typeof getSourceDocumentExtensions> | undefined;

/** Render a source document to sanitized HTML for read-only previews. */
export function sourceDocToHtml(json: JSONContent): string {
  extensions ??= getSourceDocumentExtensions();
  return sanitizeCardHtml(generateHTML(json, extensions));
}
