import { useMemo } from "react";
import { StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";
import { InlineMath, inlineMathDepth } from "@/components/math-formula";
import { splitFormulas } from "@/lib/cloze-segments";
import { useTheme } from "@/lib/theme-context";

type Props = {
  text: string;
  style?: StyleProp<TextStyle>;
  selectable?: boolean;
  numberOfLines?: number;
};

/**
 * Plain prose with its `$…$` formulas drawn, for text the tutor writes (hints,
 * explanations, replies): `$\ce{H2SO4}$` is a formula, not its source. Nothing
 * else in the text is read as markup.
 */
export function FormulaText({ text, style, selectable, numberOfLines }: Props) {
  const { colors } = useTheme();
  const parts = useMemo(() => splitFormulas(text), [text]);
  const flat = StyleSheet.flatten(style) ?? {};
  const fontSize = flat.fontSize ?? 15;
  const depth = parts.reduce(
    (deepest, part) => (part.kind === "math" ? Math.max(deepest, inlineMathDepth(part.formula, fontSize)) : deepest),
    0,
  );
  return (
    <Text
      style={[style, depth > 0 ? { paddingBottom: Math.ceil(depth) } : null]}
      selectable={selectable}
      numberOfLines={numberOfLines}
    >
      {parts.map((part, index) =>
        part.kind === "text" ? (
          part.value
        ) : (
          <InlineMath key={index} formula={part.formula} fontSize={fontSize} color={flat.color ?? colors.fgPrimary} />
        ),
      )}
    </Text>
  );
}
