import { memo, useMemo } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Icon } from "@/components/ui/icon";
import type { IconName } from "@/components/ui/icon-names";
import { NativeMenu } from "@/components/ui/native-menu";
import type { NativeMenuTreeEntry } from "@/components/ui/menu-sheet";
import { haptics } from "@/lib/haptics";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

export type FilterPill<T extends string> = {
  value: T;
  label: string;
  count?: number;
};

function PillBody({
  label,
  count,
  active,
  chevron,
  icon,
}: {
  label: string;
  count?: number;
  active: boolean;
  chevron?: boolean;
  icon?: IconName;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={[styles.pill, active && styles.pillActive]}>
      {icon ? <Icon name={icon} size={13} color={colors.fgSecondary} /> : null}
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      {count != null ? <Text style={styles.count}>{count.toLocaleString()}</Text> : null}
      {chevron ? <Icon name="arrowDown" size={11} color={colors.fgTertiary} /> : null}
    </View>
  );
}

/**
 * A pill that opens a choice menu, for filters with too many values to list.
 * Memoized: its menu can hold a native view per tag, so it should only render
 * again when its own props change, not on every keystroke in the screen's search.
 */
export const FilterMenuPill = memo(function FilterMenuPill({
  label,
  active,
  entries,
  icon,
  accessibilityLabel,
}: {
  label: string;
  active: boolean;
  entries: NativeMenuTreeEntry[];
  /** A mark before the label, e.g. for a sort rather than a filter. */
  icon?: IconName;
  accessibilityLabel?: string;
}) {
  return (
    <NativeMenu label={accessibilityLabel ?? label} entries={entries}>
      <PillBody label={label} active={active} chevron icon={icon} />
    </NativeMenu>
  );
});

/** Horizontally scrolling filter pills with counts; the selected pill is soft-filled. */
export function FilterPills<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  trailing,
  style,
}: {
  options: readonly FilterPill<T>[];
  value: T | null;
  onChange: (value: T) => void;
  accessibilityLabel?: string;
  /** Extra pills, such as FilterMenuPill, after the options. */
  trailing?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityLabel={accessibilityLabel}
      style={[styles.scroller, style]}
      contentContainerStyle={styles.row}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => {
              haptics.selection();
              onChange(option.value);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={
              option.count != null ? `${option.label}, ${option.count}` : option.label
            }
          >
            <PillBody label={option.label} count={option.count} active={active} />
          </Pressable>
        );
      })}
      {trailing}
    </ScrollView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    scroller: { flexGrow: 0 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 20,
    },
    pill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      height: 36,
      paddingHorizontal: 14,
      borderRadius: radius.pill,
      backgroundColor: colors.bgSurface,
    },
    pillActive: { backgroundColor: colors.bgActive },
    label: {
      maxWidth: 180,
      fontSize: 15,
      lineHeight: 20,
      color: colors.fgPrimary,
    },
    count: {
      fontSize: 15,
      lineHeight: 20,
      color: colors.fgTertiary,
    },
  });
}
