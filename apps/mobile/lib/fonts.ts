import { loadAsync } from "expo-font";
import { Platform, type TextStyle } from "react-native";
import { Newsreader_400Regular } from "@expo-google-fonts/newsreader/400Regular";
import { Newsreader_400Regular_Italic } from "@expo-google-fonts/newsreader/400Regular_Italic";
import { Newsreader_500Medium } from "@expo-google-fonts/newsreader/500Medium";
import { Newsreader_500Medium_Italic } from "@expo-google-fonts/newsreader/500Medium_Italic";
import { Newsreader_600SemiBold } from "@expo-google-fonts/newsreader/600SemiBold";
import { Newsreader_600SemiBold_Italic } from "@expo-google-fonts/newsreader/600SemiBold_Italic";

export type SerifWeight = 400 | 500 | 600;

const FONT_ASSETS = {
  Newsreader_400Regular,
  Newsreader_400Regular_Italic,
  Newsreader_500Medium,
  Newsreader_500Medium_Italic,
  Newsreader_600SemiBold,
  Newsreader_600SemiBold_Italic,
};

/** Each Newsreader cut is its own family; `fontWeight` doesn't select one. */
const FAMILIES: Record<SerifWeight, { normal: string; italic: string }> = {
  400: { normal: "Newsreader_400Regular", italic: "Newsreader_400Regular_Italic" },
  500: { normal: "Newsreader_500Medium", italic: "Newsreader_500Medium_Italic" },
  600: { normal: "Newsreader_600SemiBold", italic: "Newsreader_600SemiBold_Italic" },
};

const SYSTEM_SERIF = Platform.select({ ios: "ui-serif", default: "serif" });
const LOAD_TIMEOUT_MS = 2500;

let newsreaderLoaded = false;

/**
 * Loads Newsreader, settling after a short timeout so a failed or slow load
 * never holds the app on the splash. Until it resolves `serifFont` returns the
 * system serif, so the first render after a timeout still reads as serif.
 */
export async function loadAppFonts() {
  const load = loadAsync(FONT_ASSETS).then(
    () => {
      newsreaderLoaded = true;
    },
    (error: unknown) => {
      console.warn("Newsreader failed to load; using the system serif", error);
    },
  );
  await Promise.race([
    load,
    new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS)),
  ]);
}

/**
 * Serif text style. Call it while rendering (not in a module-level
 * StyleSheet), because the family depends on whether the font has loaded.
 */
export function serifFont(weight: SerifWeight = 400, italic = false): TextStyle {
  if (newsreaderLoaded) {
    return {
      fontFamily: FAMILIES[weight][italic ? "italic" : "normal"],
      fontWeight: "normal",
      fontStyle: "normal",
    };
  }
  return {
    fontFamily: SYSTEM_SERIF,
    fontWeight: String(weight) as TextStyle["fontWeight"],
    fontStyle: italic ? "italic" : "normal",
  };
}

/** Bold or medium run inside text that may be set in the serif. */
export function emphasisFont(
  fontFamily: string | undefined,
  weight: 500 | 600,
): TextStyle {
  return isSerifFamily(fontFamily)
    ? serifFont(weight)
    : { fontWeight: String(weight) as TextStyle["fontWeight"] };
}

function isSerifFamily(fontFamily: string | undefined): boolean {
  return fontFamily === SYSTEM_SERIF || Boolean(fontFamily?.startsWith("Newsreader"));
}

/** A bold and/or italic run inside text that may be set in the serif. */
export function markedFont(
  fontFamily: string | undefined,
  { bold = false, italic = false }: { bold?: boolean; italic?: boolean },
): TextStyle {
  if (isSerifFamily(fontFamily)) return serifFont(bold ? 600 : 400, italic);
  return {
    ...(bold ? { fontWeight: "600" as const } : null),
    ...(italic ? { fontStyle: "italic" as const } : null),
  };
}

