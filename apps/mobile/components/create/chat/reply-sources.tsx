import * as WebBrowser from "expo-web-browser";
import { useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/ui/icon";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

type ReplySource = { url: string; title: string };

function sourceHost(url: string): string {
  const match = /^https?:\/\/([^/?#:]+)/i.exec(url);
  return match ? match[1]!.replace(/^www\./i, "").toLowerCase() : "";
}

/** iOS can't draw most favicon.ico files, so the PNG goes first. */
const ICON_PATHS = ["/apple-touch-icon.png", "/favicon.ico"];

function SourceIcon({ styles, url }: { styles: ReturnType<typeof createStyles>; url: string }) {
  const host = sourceHost(url);
  const [attempt, setAttempt] = useState(0);
  if (attempt >= ICON_PATHS.length || !host) {
    return (
      <View style={[styles.icon, styles.iconLetter]}>
        <Text style={styles.iconText}>{(host[0] ?? "?").toUpperCase()}</Text>
      </View>
    );
  }
  return (
    <Image
      key={attempt}
      source={{ uri: `https://${host}${ICON_PATHS[attempt]}` }}
      style={styles.icon}
      onError={() => setAttempt((n) => n + 1)}
      accessibilityIgnoresInvertColors
    />
  );
}

/**
 * The web pages a reply searched and cited, like Claude's app: an
 * "N sources" pill that opens a list; a row opens the page in the in-app browser.
 */
export function ReplySources({ sources }: { sources?: ReplySource[] | null }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [open, setOpen] = useState(false);
  const links = (sources ?? []).filter((source) => sourceHost(source.url));
  if (links.length === 0) return null;
  const label = `${links.length} ${links.length === 1 ? "source" : "sources"}`;
  return (
    <View style={styles.root}>
      <Pressable
        style={({ pressed }) => [styles.pill, pressed ? styles.pressed : null]}
        onPress={() => {
          haptics.selection();
          setOpen((value) => !value);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={label}
        hitSlop={4}
      >
        <View style={styles.icons}>
          {links.slice(0, 3).map((source, i) => (
            <View key={source.url} style={i > 0 ? styles.overlap : null}>
              <SourceIcon styles={styles} url={source.url} />
            </View>
          ))}
        </View>
        <Text style={styles.pillText}>{label}</Text>
        <Icon
          name="arrowDown"
          size={12}
          color={colors.fgTertiary}
          style={open ? { transform: [{ rotate: "180deg" }] } : undefined}
        />
      </Pressable>
      {open ? (
        <View style={styles.list}>
          {links.map((source, i) => (
            <Pressable
              key={source.url}
              style={({ pressed }) => [styles.link, i > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
              onPress={() => void WebBrowser.openBrowserAsync(source.url)}
              accessibilityRole="link"
              accessibilityLabel={`${source.title}, ${sourceHost(source.url)}`}
            >
              <SourceIcon styles={styles} url={source.url} />
              <View style={styles.linkText}>
                <Text style={styles.linkTitle} numberOfLines={1}>
                  {source.title}
                </Text>
                <Text style={styles.linkHost} numberOfLines={1}>
                  {sourceHost(source.url)}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { gap: 8, alignItems: "flex-start" },
    pill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      height: 30,
      paddingLeft: 5,
      paddingRight: 10,
      borderRadius: 15,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
    },
    pillText: { fontSize: 13, fontWeight: "500", color: colors.fgSecondary },
    icons: { flexDirection: "row" },
    overlap: { marginLeft: -6 },
    icon: {
      width: 20,
      height: 20,
      borderRadius: 10,
      borderWidth: 1.5,
      borderColor: colors.bgSurface,
      backgroundColor: colors.bgSurface,
    },
    iconLetter: { alignItems: "center", justifyContent: "center", backgroundColor: colors.bgSunken },
    iconText: { fontSize: 10, fontWeight: "700", color: colors.fgTertiary },
    list: {
      alignSelf: "stretch",
      borderRadius: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
      overflow: "hidden",
    },
    link: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
    divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    linkText: { flex: 1, gap: 1 },
    linkTitle: { fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
    linkHost: { fontSize: 13, lineHeight: 17, color: colors.fgTertiary },
    pressed: { backgroundColor: colors.bgSunken },
  });
}
