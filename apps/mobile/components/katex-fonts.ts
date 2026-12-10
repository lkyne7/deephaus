/**
 * KaTeX's fonts for web views. katex.min.css names them by relative URL, which
 * Metro doesn't bundle, so without this every formula falls back to Times:
 * ≠ shows an empty box and tall brackets keep their small size.
 */
type Cut = { family: string; weight?: string; style?: string; asset: unknown };

const KATEX_CUTS: Cut[] = [
  { family: "KaTeX_AMS", asset: require("katex/dist/fonts/KaTeX_AMS-Regular.ttf") },
  { family: "KaTeX_Caligraphic", asset: require("katex/dist/fonts/KaTeX_Caligraphic-Regular.ttf") },
  { family: "KaTeX_Caligraphic", weight: "700", asset: require("katex/dist/fonts/KaTeX_Caligraphic-Bold.ttf") },
  { family: "KaTeX_Fraktur", asset: require("katex/dist/fonts/KaTeX_Fraktur-Regular.ttf") },
  { family: "KaTeX_Fraktur", weight: "700", asset: require("katex/dist/fonts/KaTeX_Fraktur-Bold.ttf") },
  { family: "KaTeX_Main", asset: require("katex/dist/fonts/KaTeX_Main-Regular.ttf") },
  { family: "KaTeX_Main", style: "italic", asset: require("katex/dist/fonts/KaTeX_Main-Italic.ttf") },
  { family: "KaTeX_Main", weight: "700", asset: require("katex/dist/fonts/KaTeX_Main-Bold.ttf") },
  {
    family: "KaTeX_Main",
    weight: "700",
    style: "italic",
    asset: require("katex/dist/fonts/KaTeX_Main-BoldItalic.ttf"),
  },
  { family: "KaTeX_Math", style: "italic", asset: require("katex/dist/fonts/KaTeX_Math-Italic.ttf") },
  {
    family: "KaTeX_Math",
    weight: "700",
    style: "italic",
    asset: require("katex/dist/fonts/KaTeX_Math-BoldItalic.ttf"),
  },
  { family: "KaTeX_SansSerif", asset: require("katex/dist/fonts/KaTeX_SansSerif-Regular.ttf") },
  { family: "KaTeX_SansSerif", style: "italic", asset: require("katex/dist/fonts/KaTeX_SansSerif-Italic.ttf") },
  { family: "KaTeX_SansSerif", weight: "700", asset: require("katex/dist/fonts/KaTeX_SansSerif-Bold.ttf") },
  { family: "KaTeX_Script", asset: require("katex/dist/fonts/KaTeX_Script-Regular.ttf") },
  { family: "KaTeX_Size1", asset: require("katex/dist/fonts/KaTeX_Size1-Regular.ttf") },
  { family: "KaTeX_Size2", asset: require("katex/dist/fonts/KaTeX_Size2-Regular.ttf") },
  { family: "KaTeX_Size3", asset: require("katex/dist/fonts/KaTeX_Size3-Regular.ttf") },
  { family: "KaTeX_Size4", asset: require("katex/dist/fonts/KaTeX_Size4-Regular.ttf") },
  { family: "KaTeX_Typewriter", asset: require("katex/dist/fonts/KaTeX_Typewriter-Regular.ttf") },
];

let added = false;

/** Makes the fonts available to this web view; each file loads only when a formula uses it. */
export function addKatexFonts() {
  if (added) return;
  added = true;
  for (const cut of KATEX_CUTS) {
    const asset = cut.asset as string | { uri?: string; default?: string };
    const uri = typeof asset === "string" ? asset : (asset?.uri ?? asset?.default);
    if (!uri) continue;
    document.fonts.add(
      new FontFace(cut.family, `url("${uri}")`, {
        weight: cut.weight ?? "400",
        style: cut.style ?? "normal",
      }),
    );
  }
}
