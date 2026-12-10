import { Fragment, useMemo, type ReactNode } from "react";
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
} from "react-native";
import { InlineMath, inlineMathDepth } from "@/components/math-formula";
import { emphasisFont, markedFont } from "@/lib/fonts";
import {
  inlineMarkupToPlainText,
  parseInlineMarkup,
  type InlineMarks,
} from "@/lib/inline-markup";
import {
  clozeLook,
  clozeSpans,
  formulaInClozeMode,
  hasMarks,
  mergeMarks,
  parseSegments,
  replaceFormulaClozes,
  type ClozeMode,
} from "@/lib/cloze-segments";
import { openCardLink } from "@/lib/open-card-link";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

type Mode = ClozeMode;

type Props = {
  text: string;
  /**
   * hidden: the asked blank (or every blank) is empty; revealed / plain: answers in the
   * cloze tint; list: every blank empty, numbered when the card has more than one.
   */
  mode?: Mode;
  activeClozeOrd?: number | null;
  /**
   * One-by-one cards, in hidden mode: asked blanks shown so far, counted from the
   * first on the card. The next one is outlined.
   */
  clozeRevealed?: number;
  /** Asked blanks in earlier parts of the card. */
  clozeStepOffset?: number;
  studyView?: boolean;
  textStyle?: StyleProp<TextStyle>;
  numberOfLines?: number;
  /**
   * Whether a tap on a link opens it. Defaults to on, except in truncated list
   * rows (`numberOfLines`), where a tap opens the card.
   */
  linksPressable?: boolean;
};

/** The style a formatted run adds to the text around it. */
function marksStyle(
  marks: InlineMarks,
  metrics: { fontSize: number; fontFamily?: string },
  base: { bold?: boolean; underline?: boolean } = {},
): TextStyle {
  const bold = base.bold || marks.bold;
  const underline = base.underline || marks.underline;
  const decoration =
    underline && marks.strike
      ? "underline line-through"
      : underline
        ? "underline"
        : marks.strike
          ? "line-through"
          : undefined;
  return {
    ...(bold || marks.italic ? markedFont(metrics.fontFamily, { bold, italic: marks.italic }) : null),
    ...(decoration ? { textDecorationLine: decoration } : null),
    ...(marks.color ? { color: marks.color } : null),
    ...(marks.sup || marks.sub ? { fontSize: Math.round(metrics.fontSize * 0.72) } : null),
  };
}

/**
 * The asked blank: a soft accent box the same width whatever the answer, so its size
 * gives nothing away. A hint sits inside it; a number marks which blank it is when the
 * card has several. Mirrors apps/web rich-text.css `.is-hidden .dh-cloze`.
 */
function ClozeBlank({
  hint,
  number,
  next,
  fontSize,
  colors,
}: {
  hint?: string;
  number?: number;
  /** One-by-one: the blank to recall next. */
  next?: boolean;
  fontSize: number;
  colors: ThemeColors;
}) {
  const height = Math.round(fontSize * 1.0);
  const label = hint != null ? (number != null ? `${number} · ${hint}` : hint) : number;
  return (
    <View
      accessible
      accessibilityLabel={`${next ? "Next blank" : "Blank"}${hint ? `, hint: ${hint}` : ""}`}
      style={{
        // Inline views don't grow to a minWidth inside Text, so an empty blank needs a width.
        // 2.8em matches the web blank (3.5 × its 0.8em text), so every blank is one size.
        width: hint ? undefined : Math.round(fontSize * 2.8),
        height,
        paddingHorizontal: hint ? 6 : 0,
        marginHorizontal: 2,
        borderRadius: 5,
        overflow: "hidden",
        backgroundColor: colors.accentSoft,
        ...(next ? { borderWidth: 2, borderColor: colors.accent } : null),
        alignItems: "center",
        justifyContent: "center",
        // Sits on the baseline like a word, dipping only a little into the descenders.
        transform: [{ translateY: Math.round(fontSize * 0.12) }],
      }}
    >
      {label != null ? (
        <Text
          style={{
            color: colors.accentInk,
            fontSize: Math.round(fontSize * (hint ? 0.8 : 0.62)),
            lineHeight: height - 2,
            fontWeight: hint ? "400" : "700",
            fontStyle: "normal",
          }}
          numberOfLines={1}
        >
          {label}
        </Text>
      ) : null}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 1.5,
          backgroundColor: colors.accent,
        }}
      />
    </View>
  );
}

/** Distinct deletions in the order they first appear, for a list's answer column. */
export function clozeAnswers(text: string | null | undefined): { ord: number; answer: string }[] {
  const seen = new Map<number, string[]>();
  const add = (ord: number, answer: string) => {
    const answers = seen.get(ord) ?? [];
    answers.push(answer);
    seen.set(ord, answers);
  };
  for (const segment of parseSegments(text ?? "")) {
    if (segment.kind === "cloze") add(segment.ord, segment.answer);
    // A deletion inside a formula is a piece of that formula: `2{{c1::NH3}}` answers `$NH3$`.
    else if (segment.kind === "math") {
      for (const span of clozeSpans(segment.formula)) add(span.ord, `$${span.answer}$`);
    }
  }
  return [...seen].map(([ord, answers]) => ({ ord, answer: answers.join(" … ") }));
}

export function ClozeText({
  text,
  mode = "plain",
  activeClozeOrd,
  clozeRevealed,
  clozeStepOffset = 0,
  studyView = false,
  textStyle,
  numberOfLines,
  linksPressable = numberOfLines == null,
}: Props) {
  const { colors } = useTheme();

  const flatTextStyle = StyleSheet.flatten([{ fontSize: 15, lineHeight: 22 }, textStyle]);
  const metrics = {
    fontSize: flatTextStyle.fontSize ?? 15,
    lineHeight: flatTextStyle.lineHeight ?? 22,
    fontFamily: flatTextStyle.fontFamily,
  };

  const styles = useMemo(
    () =>
      StyleSheet.create({
        base: {
          fontSize: metrics.fontSize,
          lineHeight: metrics.lineHeight,
        },
        // The answer put back in the blank's colours. No background: iOS paints a nested
        // Text's background from the line start once centred text wraps.
        answer: {
          ...emphasisFont(metrics.fontFamily, 600),
          color: colors.accentInk,
          textDecorationLine: "underline",
          textDecorationColor: colors.accent,
        },
        link: {
          color: colors.accentInk,
          textDecorationLine: "underline",
          textDecorationColor: colors.accent,
        },
      }),
    [metrics.fontSize, metrics.lineHeight, metrics.fontFamily, colors],
  );

  const segments = useMemo(() => parseSegments(text), [text]);

  if (!text || segments.length === 0) return null;

  // Numbers only help when several blanks show at once, as in a list.
  const numbered =
    mode === "list" &&
    new Set(segments.flatMap((segment) => (segment.kind === "cloze" ? [segment.ord] : []))).size > 1;

  /** One run of text with its formatting; a link is drawn underlined and opens on tap. */
  const runNode = (
    value: string,
    marks: InlineMarks,
    key: string,
    base: { bold?: boolean; underline?: boolean } = {},
  ): ReactNode => {
    if (!hasMarks(marks)) return value;
    const href = marks.link;
    if (!href) {
      return (
        <Text key={key} style={marksStyle(marks, metrics, base)}>
          {value}
        </Text>
      );
    }
    return (
      <Text
        key={key}
        style={[styles.link, marksStyle(marks, metrics, { ...base, underline: true })]}
        // A pressable Text takes the touch, so tapping a link on a study card
        // opens it without revealing or grading the card.
        onPress={linksPressable ? () => void openCardLink(href) : undefined}
        suppressHighlighting={!linksPressable}
        accessibilityRole={linksPressable ? "link" : undefined}
        accessibilityHint={linksPressable ? "Opens in the browser" : undefined}
      >
        {value}
      </Text>
    );
  };

  const mathColor = flatTextStyle.color ?? colors.fgPrimary;
  /** Every formula drawn, in the text or in an answer: the deepest sets the room below. */
  const drawnFormulas: string[] = [];

  /** A deletion's answer, with the formatting and any formulas written inside it. */
  const answerNodes = (answer: string, outer: InlineMarks, asAnswer: boolean, key: string) => {
    // `{{c1::$\ce{NH3}$}}` hides a formula: draw it, don't spell out its source.
    if (answer.includes("$")) {
      const base = asAnswer ? { bold: true, underline: true } : {};
      return parseSegments(answer).map((part, partIndex) => {
        const partKey = `${key}-${partIndex}`;
        if (part.kind === "math") {
          const formula = replaceFormulaClozes(part.formula, (span) => span.answer);
          drawnFormulas.push(formula);
          return (
            <InlineMath
              key={partKey}
              formula={formula}
              fontSize={metrics.fontSize}
              color={asAnswer ? colors.accentInk : mathColor}
            />
          );
        }
        // A deletion nested in an answer reads as its own answer.
        const value = part.kind === "cloze" ? part.answer : part.value;
        return runNode(value, mergeMarks(outer, part.marks), partKey, base);
      });
    }
    const runs = parseInlineMarkup(answer);
    // A short answer stays on one line; a long one may wrap.
    const keepTogether = asAnswer && runs.reduce((length, run) => length + run.text.length, 0) <= 24;
    return runs.map((run, runIndex) => {
      const marks = mergeMarks(outer, run.marks);
      const value = keepTogether ? run.text.replace(/ /g, "\u00A0") : run.text;
      // Inside an answer the enclosing Text already draws it bold and underlined.
      return runNode(value, marks, `${key}-${runIndex}`, asAnswer ? { bold: true, underline: true } : {});
    });
  };

  const stepping = mode === "hidden" && clozeRevealed != null && activeClozeOrd != null;
  let step = clozeStepOffset;

  /** A formula with its own deletions blanked or answered, as the web draws it. */
  const formulaInMode = (formula: string) =>
    formulaInClozeMode(formula, {
      mode,
      activeClozeOrd,
      studyView,
      // Each asked deletion in a formula is a step of its own on a one-by-one card.
      shownStep: stepping ? () => step++ < (clozeRevealed ?? 0) : undefined,
    });

  const nodes: ReactNode[] = segments.map((segment, index) => {
    if (segment.kind === "text") return runNode(segment.value, segment.marks, `t-${index}`);

    if (segment.kind === "math") {
      const formula = formulaInMode(segment.formula);
      drawnFormulas.push(formula);
      return <InlineMath key={`m-${index}`} formula={formula} fontSize={metrics.fontSize} color={mathColor} />;
    }

    let look = clozeLook(segment.ord, mode, activeClozeOrd, studyView);
    let next = false;
    if (stepping && look === "blank" && segment.ord === activeClozeOrd) {
      const index = step++;
      // Shown already: the answer, as on the answer side.
      if (index < clozeRevealed) look = "answer";
      else next = index === clozeRevealed;
    }
    if (look === "text") return answerNodes(segment.answer, segment.marks, false, `c-${index}`);
    if (look === "answer") {
      return (
        <Text key={`c-${index}`} style={styles.answer}>
          {answerNodes(segment.answer, segment.marks, true, `c-${index}`)}
        </Text>
      );
    }
    return (
      // The zero-width space keeps a line that holds only a blank centred: iOS lays out a
      // line of nothing but an inline view from the leading edge.
      <Fragment key={`c-${index}`}>
        {"\u200B"}
        <ClozeBlank
          hint={segment.hint ? inlineMarkupToPlainText(segment.hint) : undefined}
          number={numbered ? segment.ord : undefined}
          next={next}
          fontSize={metrics.fontSize}
          colors={colors}
        />
      </Fragment>
    );
  });

  const mathDepth = drawnFormulas.reduce(
    (deepest, formula) => Math.max(deepest, inlineMathDepth(formula, metrics.fontSize)),
    0,
  );

  return (
    <Text
      numberOfLines={numberOfLines}
      style={[
        styles.base,
        textStyle,
        mathDepth > 0 ? { paddingBottom: Math.ceil(mathDepth) } : null,
      ]}
    >
      {nodes}
    </Text>
  );
}
