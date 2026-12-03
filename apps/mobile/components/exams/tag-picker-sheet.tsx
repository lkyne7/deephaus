import { tagLeafName, tagParentPath, type TagTreeNode } from "@deephaus/shared";
import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Field } from "@/components/ui/input";
import { NativeSheet } from "@/components/ui/native-sheet";
import {
  coveringTag,
  searchExamTags,
  TAG_SEARCH_LIMIT,
  type ExamTagIndex,
} from "@/lib/exam-tags";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

type Row = { path: string; name: string; count: number | undefined; hasChildren: boolean };

function cardsLabel(count: number | undefined): string | null {
  if (count == null) return null;
  return `${count.toLocaleString()} card${count === 1 ? "" : "s"}`;
}

/**
 * Picks the tags an exam covers. One level at a time: a tag with subtags opens
 * to them, and ticking a tag takes all its subtags. Typing searches every tag.
 */
export function TagPickerSheet({
  visible,
  onClose,
  index,
  selected,
  onToggle,
}: {
  visible: boolean;
  onClose: () => void;
  index: ExamTagIndex;
  selected: ReadonlySet<string>;
  onToggle: (path: string) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [parent, setParent] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  // Each opening starts at the top with an empty search.
  useEffect(() => {
    if (!visible) {
      setParent(null);
      setQuery("");
    }
  }, [visible]);

  const searching = query.trim().length > 0;
  const rows = useMemo<Row[]>(() => {
    if (searching) {
      return searchExamTags(index.paths, query).map((path) => {
        const node = index.byPath.get(path);
        return {
          path,
          name: path,
          count: node?.count,
          hasChildren: (node?.children.length ?? 0) > 0,
        };
      });
    }
    const level: TagTreeNode[] = parent
      ? (index.byPath.get(parent)?.children ?? [])
      : index.roots;
    return level.map((node) => ({
      path: node.path,
      name: node.name,
      count: node.count,
      hasChildren: node.children.length > 0,
    }));
  }, [index, parent, query, searching]);

  const title = searching ? "Search" : parent ? tagLeafName(parent) : "Tags";

  return (
    <NativeSheet
      visible={visible}
      onClose={onClose}
      title={title}
      detents={["large"]}
      leading={
        parent && !searching ? (
          <Button
            variant="secondary"
            size="md"
            iconOnly
            leadingIcon="arrowLeft"
            label="Back"
            onPress={() => setParent(tagParentPath(parent))}
          />
        ) : undefined
      }
      trailing={<Button size="md" variant="brand" label="Done" onPress={onClose} />}
    >
      <View style={styles.searchWrap}>
        <Field
          leadingIcon="search"
          value={query}
          onChangeText={setQuery}
          placeholder="Search tags"
          accessibilityLabel="Search tags"
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
        />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.path}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.list}
        initialNumToRender={20}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {searching ? "No tags match." : "No tags here."}
          </Text>
        }
        ListFooterComponent={
          searching && rows.length >= TAG_SEARCH_LIMIT ? (
            <Text style={styles.empty}>
              Showing the first {TAG_SEARCH_LIMIT}. Type more to narrow it down.
            </Text>
          ) : null
        }
        renderItem={({ item, index: position }) => {
          const covering = coveringTag(selected, item.path);
          const checked = selected.has(item.path) || covering != null;
          const detail = covering
            ? `Included with ${tagLeafName(covering)}`
            : cardsLabel(item.count);
          return (
            <View style={[styles.row, position > 0 && styles.rowLine]}>
              <Pressable
                onPress={() => onToggle(item.path)}
                disabled={covering != null}
                accessibilityRole="checkbox"
                accessibilityState={{ checked, disabled: covering != null }}
                accessibilityLabel={item.name}
                accessibilityHint={covering ? `Included with ${covering}` : undefined}
                style={({ pressed }) => [styles.option, pressed && styles.pressed]}
              >
                <View style={styles.text}>
                  <Text style={styles.name} numberOfLines={searching ? 2 : 1}>
                    {item.name}
                  </Text>
                  {detail ? <Text style={styles.detail}>{detail}</Text> : null}
                </View>
                <View style={[styles.check, covering != null && styles.covered]}>
                  {checked ? <Icon name="check" size={20} color={colors.accent} /> : null}
                </View>
              </Pressable>
              {item.hasChildren && !searching ? (
                <Pressable
                  onPress={() => setParent(item.path)}
                  accessibilityRole="button"
                  accessibilityLabel={`Show tags under ${item.name}`}
                  hitSlop={6}
                  style={({ pressed }) => [styles.open, pressed && styles.pressed]}
                >
                  <Icon name="arrowRightSmall" size={18} color={colors.fgTertiary} />
                </Pressable>
              ) : null}
            </View>
          );
        }}
      />
    </NativeSheet>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    searchWrap: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 },
    list: { paddingBottom: 40 },
    row: { flexDirection: "row", alignItems: "stretch", marginLeft: 16 },
    rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    option: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 56,
      paddingVertical: 10,
      paddingRight: 12,
    },
    pressed: { backgroundColor: colors.bgHover },
    text: { flex: 1, minWidth: 0 },
    name: { fontSize: 16, lineHeight: 22, color: colors.fgPrimary },
    detail: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    check: { width: 22, alignItems: "center" },
    covered: { opacity: 0.45 },
    open: {
      width: 48,
      alignItems: "center",
      justifyContent: "center",
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: colors.line,
    },
    empty: {
      paddingHorizontal: 16,
      paddingVertical: 20,
      fontSize: 13,
      lineHeight: 18,
      color: colors.fgTertiary,
      textAlign: "center",
    },
  });
}
