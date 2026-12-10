import type { JSONContent } from "@tiptap/core";

// Reading a source document as text needs none of the editor. Kept apart from
// source-doc.ts (which renders HTML with the editor's extensions) so a page
// that only reads text, as every signed-in page does through the offline API
// layer, doesn't load the editor, the maths renderer and the code highlighter
// with it.

export function emptySourceDoc(): JSONContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

export function isEmptySourceDoc(json: JSONContent | null | undefined): boolean {
  if (!json || !Array.isArray(json.content)) return true;
  return sourceDocToPlainText(json).trim().length === 0;
}

/**
 * Flatten a source document to plain text, headings as markdown (`## Title`).
 * Page/slide heading markers are
 * preserved as `--- Page N ---` / `--- Slide N ---` lines so downstream chunking
 * (which splits on those markers) keeps mapping cards to the right page.
 */
export function sourceDocToPlainText(json: JSONContent): string {
  const lines: string[] = [];

  function inlineText(node: JSONContent): string {
    if (node.type === "text") return node.text ?? "";
    if (node.type === "latexInline") return `$${String(node.attrs?.formula ?? "")}$`;
    if (node.type === "latexBlock") return `$$${String(node.attrs?.formula ?? "")}$$`;
    if (node.type === "hardBreak") return "\n";
    return (node.content ?? []).map(inlineText).join("");
  }

  /** A block's text; blocks inside it (two paragraphs in a cell) keep a space between them. */
  function blockText(node: JSONContent): string {
    const children = node.content ?? [];
    if (!children.length) return inlineText(node).trim();
    const isInline = (child: JSONContent) => ["text", "latexInline", "hardBreak"].includes(child.type ?? "");
    if (children.some(isInline)) return children.map(inlineText).join("").trim();
    return children.map(blockText).filter(Boolean).join(" ");
  }

  /** One line per item, nested lists indented under the item they belong to. */
  function listLines(node: JSONContent, depth: number): string[] {
    return (node.content ?? []).flatMap((item) => {
      const children = item.content ?? [];
      const isList = (child: JSONContent) => /^(?:bullet|ordered|task)List$/.test(child.type ?? "");
      const text = blockText({ ...item, content: children.filter((child) => !isList(child)) });
      const box = node.type === "taskList" ? `[${item.attrs?.checked ? "x" : " "}] ` : "";
      return [
        ...(text ? [`${"  ".repeat(depth)}- ${box}${text}`] : []),
        ...children.filter(isList).flatMap((child) => listLines(child, text ? depth + 1 : depth)),
      ];
    });
  }

  function pageMarker(text: string): string | null {
    const match = text.trim().match(/^(page|slide)\s+(\d+)$/i);
    if (!match) return null;
    const unit = match[1]!.toLowerCase() === "slide" ? "Slide" : "Page";
    return `--- ${unit} ${match[2]} ---`;
  }

  function walkBlock(node: JSONContent) {
    switch (node.type) {
      case "heading": {
        const text = (node.content ?? []).map(inlineText).join("").trim();
        if (!text) return;
        // Kept as markdown headings so chunking, outlines and section names
        // can still see a page's structure (websites, Notion, edited docs).
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
        lines.push(pageMarker(text) ?? `${"#".repeat(level)} ${text}`);
        return;
      }
      case "paragraph": {
        const text = (node.content ?? []).map(inlineText).join("").trim();
        if (text) lines.push(text);
        return;
      }
      case "bulletList":
      case "orderedList":
        lines.push(...listLines(node, 0));
        return;
      case "taskList": {
        const items = listLines(node, 0);
        if (items.length) lines.push(items.join("\n"));
        return;
      }
      case "callout":
      case "toggle":
      case "toggleContent": {
        (node.content ?? []).forEach(walkBlock);
        return;
      }
      case "toggleSummary": {
        const text = (node.content ?? []).map(inlineText).join("").trim();
        if (text) lines.push(text);
        return;
      }
      case "codeBlock": {
        const text = (node.content ?? []).map((n) => n.text ?? "").join("").trimEnd();
        if (text) lines.push(text);
        return;
      }
      case "blockquote": {
        const text = blockText(node);
        if (text) lines.push(text);
        return;
      }
      case "image":
        return; // images carry no text
      case "table": {
        const rows = (node.content ?? [])
          .map((row) =>
            (row.content ?? [])
              .map(blockText)
              .join("\t"),
          )
          .filter(Boolean);
        if (rows.length) lines.push(rows.join("\n"));
        return;
      }
      default: {
        const text = blockText(node);
        if (text) lines.push(text);
      }
    }
  }

  (json.content ?? []).forEach(walkBlock);
  return lines.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}
