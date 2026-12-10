"use client";

import { renderKatex, splitFormulas } from "@deephaus/rich-text";
import { Fragment, memo, useMemo } from "react";
import "./rich-text.css";

/**
 * Prose with its `$…$` formulas drawn, and nothing else read as markup: the
 * tutor's hints and explanations, which name a formula or an equation in the
 * middle of a sentence ("$\ce{Fe^3+}$ gives a red-brown precipitate").
 * Renders inline, so it fits inside a heading, a list item or a paragraph.
 */
export const FormulaText = memo(function FormulaText({ text }: { text: string | null | undefined }) {
  const segments = useMemo(() => splitFormulas(text ?? ""), [text]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.type === "text" ? (
          <Fragment key={index}>{segment.value}</Fragment>
        ) : (
          <span
            key={index}
            className="dh-latex-inline"
            // KaTeX output only: the formula's source is escaped by KaTeX itself.
            dangerouslySetInnerHTML={{ __html: renderKatex(segment.value, false) }}
          />
        ),
      )}
    </>
  );
});
