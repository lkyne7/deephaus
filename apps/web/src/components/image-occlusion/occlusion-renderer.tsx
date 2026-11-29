"use client";
import { ManagedCardImage } from "@/components/managed-card-image";

import {
  cardMediaDisplayUrlSized,
  enabledOcclusionRects,
  occlusionMode,
  occlusionRectOrd,
  sortOcclusionRectsForReading,
  type ImageOcclusionData,
} from "@deephaus/shared";
import { useEffect, useMemo, useState } from "react";
import "./image-occlusion.css";

type Props = {
  data: ImageOcclusionData | null;
  /** Active group (1–9); its regions are the ones asked. */
  activeOrd?: number | null;
  revealed?: boolean;
  studyView?: boolean;
  className?: string;
};

/**
 * An occlusion card while studying. "Hide all, guess one" covers every label
 * and colours the asked one; "hide one, guess one" covers only the asked one.
 * A mask shows its hint, or "?", never its answer. Once revealed, the asked
 * box is outlined and its answer appears under the picture.
 */
export function OcclusionRenderer({ data, activeOrd, revealed = false, studyView = false, className }: Props) {
  const rects = useMemo(() => (data ? enabledOcclusionRects(data) : []), [data]);
  const [showAll, setShowAll] = useState(false);
  const hideOrd = activeOrd != null && activeOrd > 0 ? activeOrd : null;
  const mode = data ? occlusionMode(data) : "hide-all";

  useEffect(() => setShowAll(false), [hideOrd, revealed, data?.imageUrl]);

  const asked = useMemo(
    () => sortOcclusionRectsForReading(rects.filter((rect) => occlusionRectOrd(rect) === hideOrd)),
    [rects, hideOrd],
  );
  const answer = asked.map((rect) => rect.label?.trim()).filter(Boolean).join(", ");
  const othersCovered = mode === "hide-all" && rects.length > asked.length;

  if (!data?.imageUrl) return null;

  return (
    <div className={`io-study${className ? ` ${className}` : ""}`}>
      <div className="io-study__frame">
        <ManagedCardImage
          original={data.imageUrl}
          src={cardMediaDisplayUrlSized(data.imageUrl, studyView ? "study" : "preview")}
          alt="Occlusion image"
          draggable={false}
        />
        {rects.map((rect) => {
          const isAsked = hideOrd != null && occlusionRectOrd(rect) === hideOrd;
          let state: "asked" | "shown" | "covered" | "preview" | null;
          if (hideOrd == null) state = "preview";
          else if (isAsked) state = revealed ? "shown" : "asked";
          else if (mode === "hide-one" || (revealed && showAll)) state = null;
          else state = "covered";
          if (!state) return null;
          const hint = state === "asked" ? rect.hint?.trim() : undefined;
          return (
            <div
              key={rect.id}
              className={`io-s io-s--${state}`}
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`,
              }}
            >
              {state === "asked" ? <span className="io-s__mark">{hint || "?"}</span> : null}
            </div>
          );
        })}
      </div>
      {revealed && hideOrd != null && (answer || othersCovered) ? (
        <div className="io-answer">
          {answer ? <span className="io-answer__text">{answer}</span> : null}
          {othersCovered ? (
            <button type="button" className="io-answer__toggle" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Cover other labels" : "Show all labels"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
