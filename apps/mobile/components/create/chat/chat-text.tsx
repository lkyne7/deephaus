import { useMemo, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

type Block =
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; text: string }
  | { kind: "list"; ordered: boolean; items: { marker: string; text: string }[] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

/** Markdown the assistant writes, as blocks: paragraphs, headings, lists. */
export function chatBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join(" ").trim() });
    paragraph = [];
  };
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", text: heading[1]!.trim() });
    } else if (bullet || numbered) {
      flush();
      const ordered = Boolean(numbered);
      const item = numbered
        ? { marker: `${numbered[1]}.`, text: numbered[2]!.trim() }
        : { marker: "•", text: bullet![1]!.trim() };
      const last = blocks[blocks.length - 1];
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item);
      else blocks.push({ kind: "list", ordered, items: [item] });
    } else {
      const last = blocks[blocks.length - 1];
      // A wrapped line continues the list item above it.
      if (!paragraph.length && last?.kind === "list" && /^\s{2,}/.test(line)) {
        const item = last.items[last.items.length - 1]!;
        item.text = `${item.text} ${line.trim()}`;
      } else {
        paragraph.push(line.trim());
      }
    }
  }
  flush();
  return blocks;
}

/** **bold**, *italic* and `code` inside a line. */
function inline(text: string, styles: ReturnType<typeof createStyles>): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith("**")) {
      parts.push(
        <Text key={key++} style={styles.bold}>
          {token.slice(2, -2)}
        </Text>,
      );
    } else if (token.startsWith("`")) {
      parts.push(
        <Text key={key++} style={styles.code}>
          {token.slice(1, -1)}
        </Text>,
      );
    } else {
      parts.push(
        <Text key={key++} style={styles.italic}>
          {token.slice(1, -1)}
        </Text>,
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/**
 * An assistant reply as Claude's iOS app shows it: system sans-serif, no
 * bubble, with lists and bold drawn properly. Long-press selects text.
 */
export function ChatText({ text }: { text: string }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const blocks = useMemo(() => chatBlocks(text), [text]);
  return (
    <View style={styles.root}>
      {blocks.map((block, i) => {
        if (block.kind === "heading") {
          return (
            <Text key={i} style={[styles.body, styles.heading]} selectable>
              {inline(block.text, styles)}
            </Text>
          );
        }
        if (block.kind === "paragraph") {
          return (
            <Text key={i} style={styles.body} selectable>
              {inline(block.text, styles)}
            </Text>
          );
        }
        // Wide enough for the longest number, so the text lines up.
        const markerWidth = block.ordered ? 10 + String(block.items.length).length * 9 : 16;
        return (
          <View key={i} style={styles.list}>
            {block.items.map((item, j) => (
              <View key={j} style={styles.item}>
                <Text style={[styles.marker, { width: markerWidth }]}>{item.marker}</Text>
                <Text style={[styles.body, styles.itemText]} selectable>
                  {inline(item.text, styles)}
                </Text>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { gap: 12 },
    body: { fontSize: 16, lineHeight: 24, color: colors.fgPrimary },
    heading: { fontWeight: "600", fontSize: 17 },
    bold: { fontWeight: "600" },
    italic: { fontStyle: "italic" },
    code: { fontFamily: "Menlo", fontSize: 14, backgroundColor: colors.bgSunken },
    list: { gap: 6 },
    item: { flexDirection: "row" },
    marker: { fontSize: 16, lineHeight: 24, color: colors.fgSecondary },
    itemText: { flex: 1, minWidth: 0 },
  });
}
