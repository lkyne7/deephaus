import { ApiError, type SourceDocument } from "@deephaus/api-client";
import type { JSONContent } from "@tiptap/core";
import { useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { LoadError } from "@/components/load-error";
import SourceDocumentView, { type SourceDocumentTheme } from "@/components/source-document-dom";
import { ScreenHeader } from "@/components/ui/screen-header";
import { ParagraphSkeleton } from "@/components/ui/skeleton-patterns";
import { api } from "@/lib/api";
import { serverError } from "@/lib/friendly-error";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

/** Sources whose uploaded file is kept, so the original can be shown. */
const FILE_TYPES = new Set(["pdf", "docx", "pptx", "video"]);

type Loaded =
  | { kind: "file"; url: string }
  | { kind: "document"; doc: JSONContent };

function errorText(error: unknown): string {
  if (error instanceof ApiError && error.status === 425) {
    return "This source is still being read. Try again in a minute.";
  }
  // Sources are read from the server; with no answer, say so plainly.
  return serverError(error);
}

/**
 * One of a deck's sources, opened from the deck page: an uploaded PDF (or Word,
 * PowerPoint or video file) as the file itself, and anything else (pasted text,
 * Markdown, a website, a transcript) as its text, formatted as on the web.
 */
export default function SourceScreen() {
  const { colors, colorScheme } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const params = useLocalSearchParams<{ sourceId: string; title?: string; type?: string }>();
  const sourceId = params.sourceId;
  const title = params.title?.trim() || "Source";
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** A large PDF takes a few seconds to download before the web view draws it. */
  const [fileLoading, setFileLoading] = useState(true);

  const documentTheme = useMemo<SourceDocumentTheme>(
    () => ({
      scheme: colorScheme,
      text: colors.fgPrimary,
      muted: colors.fgTertiary,
      link: colors.accentInk,
      border: colors.line,
      codeBg: colors.bgSunken,
      surface: colors.bgSurface,
    }),
    [colors, colorScheme],
  );

  useEffect(() => {
    if (!sourceId) return;
    let cancelled = false;
    setLoaded(null);
    setError(null);
    setFileLoading(true);
    void (async () => {
      try {
        if (FILE_TYPES.has(params.type ?? "")) {
          try {
            const link = await api.getSourceFile(sourceId);
            if (!cancelled) setLoaded({ kind: "file", url: link.url });
            return;
          } catch (e) {
            // No stored original (an older source, or one added from a link): show its text.
            if (!(e instanceof ApiError && e.status === 404)) throw e;
          }
        }
        const result: SourceDocument = await api.getSourceDocument(sourceId);
        if (!cancelled) setLoaded({ kind: "document", doc: result.content as JSONContent });
      } catch (e) {
        if (!cancelled) setError(errorText(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceId, params.type, attempt]);

  // A source that failed to open offline opens by itself on reconnecting.
  const online = useOnline();
  const failed = error != null;
  useEffect(() => {
    if (online && failed) setAttempt((n) => n + 1);
    // Only a change in connection retries; a failure while online waits for Try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const openLink = useCallback(async (href: string) => {
    await WebBrowser.openBrowserAsync(href);
  }, []);

  return (
    <View style={styles.root}>
      <ScreenHeader title={title} backFallback="/decks" />
      {error ? (
        <LoadError
          title="Couldn’t open this source"
          message={error}
          onRetry={() => setAttempt((n) => n + 1)}
          style={styles.error}
        />
      ) : !loaded ? (
        <ParagraphSkeleton lines={12} label="Loading the source" style={styles.skeleton} />
      ) : loaded.kind === "file" ? (
        <View style={styles.web}>
          <WebView
            source={{ uri: loaded.url }}
            style={styles.web}
            originWhitelist={["https://*"]}
            allowsInlineMediaPlayback
            contentInsetAdjustmentBehavior="automatic"
            onLoadEnd={() => setFileLoading(false)}
            // Android's WebView can't draw a PDF; hand the file to the browser instead.
            onError={() => {
              setFileLoading(false);
              if (Platform.OS === "android") void openLink(loaded.url);
            }}
          />
          {fileLoading ? (
            <View style={styles.loading} pointerEvents="none">
              <ParagraphSkeleton lines={12} label="Loading the file" style={styles.skeleton} />
            </View>
          ) : null}
        </View>
      ) : (
        <SourceDocumentView
          doc={loaded.doc}
          theme={documentTheme}
          onOpenLink={openLink}
          dom={{
            style: styles.web,
            containerStyle: styles.web,
            contentInsetAdjustmentBehavior: "automatic",
            automaticallyAdjustContentInsets: true,
          }}
        />
      )}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    web: { flex: 1, backgroundColor: colors.bgCanvas },
    // Under the header, in the page's reading width.
    skeleton: { paddingHorizontal: 20, paddingTop: 16 },
    // Over the web view while the file downloads; a large PDF takes a few seconds.
    loading: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: colors.bgCanvas,
    },
    error: { marginTop: 120 },
  });
}
