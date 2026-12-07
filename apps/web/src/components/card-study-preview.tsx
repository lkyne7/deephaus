"use client";
import { ManagedCardImage } from "@/components/managed-card-image";

import {
  cardMediaDisplayUrlSized,
  extractCardMediaUrls,
  extractClozeOrdinals,
  imageUrlFromCardFields,
  occlusionOrdinals,
  parseCardContent,
  parseImageOcclusionData,
} from "@deephaus/shared";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { OcclusionRenderer } from "@/components/image-occlusion/occlusion-renderer";
import { CardContentRenderer } from "@/components/rich-text/card-content-renderer";
import { StudyCardTags } from "@/components/study-card-tags";
import { clozeStepCount } from "@/lib/study/one-by-one";
import { motionTokens, motionTransition, scaleIn } from "@/lib/motion";
import "./card-study-preview.css";

/** Past this many cards, the preview steps through them instead of a row of buttons. */
const ORD_CHIP_LIMIT = 8;

export type CardStudyPreviewCard = {
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  tags?: string[];
  /** Cloze cards: the preview reveals the asked blanks one at a time, as study does. */
  one_by_one?: boolean;
};

type LauncherProps = {
  card: CardStudyPreviewCard;
  disabled?: boolean;
  /** Shorter control for editor sidebars */
  compact?: boolean;
};

export function previewThumbnailUrl(card: CardStudyPreviewCard): string | null {
  if (card.type === "image-occlusion") {
    const data = parseImageOcclusionData(card.occlusion_data);
    return (
      data?.imageUrl ??
      imageUrlFromCardFields(card.front, card.back ?? card.extra) ??
      null
    );
  }
  if (card.type === "cloze") {
    return extractCardMediaUrls(card.cloze_text, card.extra)[0] ?? null;
  }
  return extractCardMediaUrls(card.front, card.back, card.extra)[0] ?? null;
}

export function CardStudyPreviewLauncher({ card, disabled, compact }: LauncherProps) {
  const [open, setOpen] = useState(false);
  const thumbUrl = useMemo(() => previewThumbnailUrl(card), [card]);

  return (
    <>
      <button
        type="button"
        className={`card-study-preview-trigger${compact ? " card-study-preview-trigger--compact" : ""}`}
        disabled={disabled}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        {thumbUrl ? (
          <ManagedCardImage
            original={thumbUrl}
            src={cardMediaDisplayUrlSized(thumbUrl, "thumb")}
            alt=""
            className="card-study-preview-trigger-thumb"
          />
        ) : compact ? null : (
          <span
            className="card-study-preview-trigger-thumb card-study-preview-trigger-thumb--placeholder"
            aria-hidden
          >
            <i className="ri-eye-line" />
          </span>
        )}
        <span className="card-study-preview-trigger-label">
          <i className="ri-play-circle-line" aria-hidden />
          Preview
        </span>
      </button>
      <CardStudyPreviewOverlay open={open} onClose={() => setOpen(false)}>
        <CardStudyPreviewContent card={card} onClose={() => setOpen(false)} />
      </CardStudyPreviewOverlay>
    </>
  );
}

/** Step through several cards as they will look in a study session. */
export function CardStudyPreviewDeck({
  cards,
  open,
  onClose,
  title,
}: {
  cards: CardStudyPreviewCard[];
  open: boolean;
  onClose: () => void;
  /** Shown in the dialog header in place of "Study preview". */
  title?: string;
}) {
  const [index, setIndex] = useState(0);
  const last = cards.length - 1;
  const current = cards[Math.min(index, Math.max(0, last))];

  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "ArrowRight") setIndex((value) => Math.min(last, value + 1));
      if (event.key === "ArrowLeft") setIndex((value) => Math.max(0, value - 1));
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, last]);

  if (!current) return null;

  return (
    <CardStudyPreviewOverlay open={open} onClose={onClose}>
      <CardStudyPreviewContent
        card={current}
        onClose={onClose}
        title={title}
        dockExtra={
          <span className="card-study-preview-pager">
            <button
              type="button"
              aria-label="Previous card"
              disabled={index === 0}
              onClick={() => setIndex((value) => Math.max(0, value - 1))}
            >
              <i className="ri-arrow-left-s-line" aria-hidden />
            </button>
            <span>
              {index + 1} of {cards.length}
            </span>
            <button
              type="button"
              aria-label="Next card"
              disabled={index >= last}
              onClick={() => setIndex((value) => Math.min(last, value + 1))}
            >
              <i className="ri-arrow-right-s-line" aria-hidden />
            </button>
          </span>
        }
      />
    </CardStudyPreviewOverlay>
  );
}

type OverlayProps = {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
};

function CardStudyPreviewOverlay({ open, onClose, children }: OverlayProps) {
  const reducedMotion = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    },
    [onClose],
  );

  useEffect(() => {
    if (!open) return;
    document.addEventListener("keydown", handleKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, handleKeyDown]);

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <m.div
          key="study-preview-overlay"
          className="card-study-preview-overlay"
          role="presentation"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={motionTransition(motionTokens.duration.fast, undefined, reducedMotion ?? false)}
          onMouseDown={onClose}
        >
          <m.div
            ref={dialogRef}
            className="card-study-preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Study preview"
            tabIndex={-1}
            variants={scaleIn}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={motionTransition(undefined, undefined, reducedMotion ?? false)}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {children}
          </m.div>
        </m.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

function CardStudyPreviewContent({
  card,
  onClose,
  title = "Study preview",
  dockExtra,
}: {
  card: CardStudyPreviewCard;
  onClose: () => void;
  title?: string;
  /** Extra controls beside "Show answer", such as a pager. */
  dockExtra?: ReactNode;
}) {
  const [revealed, setRevealed] = useState(false);
  const [clozeOrd, setClozeOrd] = useState(1);
  const [occlusionOrd, setOcclusionOrd] = useState(1);
  /** One-by-one cards: blanks of the previewed number shown so far. */
  const [shown, setShown] = useState(0);

  const clozeOrds = useMemo(
    () => (card.type === "cloze" ? extractClozeOrdinals(card.cloze_text) : []),
    [card.type, card.cloze_text],
  );

  const occlusionOrds = useMemo(() => {
    if (card.type !== "image-occlusion") return [];
    const data = parseImageOcclusionData(card.occlusion_data);
    return data ? occlusionOrdinals(data) : [];
  }, [card.type, card.occlusion_data]);

  useEffect(() => {
    setRevealed(false);
    setClozeOrd(1);
    setOcclusionOrd(1);
    setShown(0);
  }, [card.type, card.front, card.back, card.cloze_text, card.extra, card.occlusion_data, card.one_by_one]);

  // Another number starts its blanks over.
  useEffect(() => {
    setShown(0);
  }, [clozeOrd]);

  const stepTotal = useMemo(
    () => (card.type === "cloze" && card.one_by_one ? clozeStepCount(card.cloze_text, clozeOrd) : 0),
    [card.type, card.one_by_one, card.cloze_text, clozeOrd],
  );
  /** Uncovering blanks one at a time, as in study: fewer than two reveal as usual. */
  const stepping = stepTotal > 1 && !revealed;
  const shownBlanks = Math.min(shown, Math.max(0, stepTotal - 1));

  useEffect(() => {
    if (clozeOrds.length > 0 && !clozeOrds.includes(clozeOrd)) {
      setClozeOrd(clozeOrds[0]!);
    }
  }, [clozeOrds, clozeOrd]);

  useEffect(() => {
    if (occlusionOrds.length > 0 && !occlusionOrds.includes(occlusionOrd)) {
      setOcclusionOrd(occlusionOrds[0]!);
    }
  }, [occlusionOrds, occlusionOrd]);

  const toggleReveal = useCallback(() => {
    setRevealed((value) => !value);
    setShown(0);
  }, []);

  /** Space and "Reveal next": the next blank, then the answer after the last one. */
  const revealNext = useCallback(() => {
    if (!stepping) {
      toggleReveal();
      return;
    }
    if (shownBlanks + 1 >= stepTotal) setRevealed(true);
    else setShown(shownBlanks + 1);
  }, [shownBlanks, stepTotal, stepping, toggleReveal]);

  /** Whether "Show answer" can reveal study content (matches reviewer, not just the back field). */
  const canReveal = useMemo(() => {
    if (card.type === "image-occlusion") {
      const data = parseImageOcclusionData(card.occlusion_data);
      return Boolean(data?.imageUrl || card.front?.trim());
    }
    if (card.type === "cloze") {
      return Boolean(card.cloze_text?.trim());
    }
    return Boolean(card.front?.trim());
  }, [card]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== " " && event.code !== "Space") return;
      event.preventDefault();
      event.stopPropagation();
      if (!canReveal) return;
      revealNext();
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [canReveal, revealNext]);

  const showOrdPicker =
    (card.type === "cloze" && clozeOrds.length > 1) ||
    (card.type === "image-occlusion" && occlusionOrds.length > 1);

  const activeOrds = card.type === "cloze" ? clozeOrds : occlusionOrds;
  const activeOrd = card.type === "cloze" ? clozeOrd : occlusionOrd;

  function renderQuestion() {
    if (card.type === "image-occlusion") {
      const data = parseImageOcclusionData(card.occlusion_data);
      if (!data?.imageUrl) {
        return <p className="card-study-preview-empty">Add occlusion regions to preview study.</p>;
      }
      return (
        <>
          {(() => {
            const caption = parseCardContent(card.front ?? "")
              .filter((segment) => segment.type === "text")
              .map((segment) => segment.value)
              .join("\n")
              .trim();
            return caption ? <CardContentRenderer content={caption} studyView /> : null;
          })()}
          <OcclusionRenderer
            data={data}
            activeOrd={occlusionOrds.length > 0 ? occlusionOrd : null}
            revealed={revealed}
            studyView
            className="card-study-preview-occlusion"
          />
        </>
      );
    }

    if (card.type === "cloze") {
      if (!card.cloze_text?.trim()) {
        return <p className="card-study-preview-empty">Add cloze text to preview study.</p>;
      }
      return (
        <div
          onClick={
            stepping
              ? (event) => {
                  const blank = (event.target as HTMLElement).closest(".dh-cloze");
                  if (blank && !blank.hasAttribute("data-cloze-revealed")) revealNext();
                }
              : undefined
          }
        >
          <CardContentRenderer
            content={card.cloze_text}
            clozeMode={revealed ? "revealed" : "hidden"}
            activeClozeOrd={clozeOrds.length > 0 ? clozeOrd : null}
            clozeRevealed={stepping ? shownBlanks : undefined}
            studyView
          />
        </div>
      );
    }

    if (!card.front?.trim()) {
      return <p className="card-study-preview-empty">Add a question to preview study.</p>;
    }

    return <CardContentRenderer content={card.front} studyView />;
  }

  function renderAnswer() {
    if (!revealed) return null;

    const answer = card.type === "cloze" ? card.extra : (card.back ?? card.extra);
    if (!answer?.trim()) return null;
    const answerIsExtra = card.type === "cloze" || !card.back;

    return (
      <div className={`card-study-preview-answer${answerIsExtra ? " is-extra" : ""}`}>
        <div className="card-study-preview-divider" />
        <CardContentRenderer content={answer} studyView />
      </div>
    );
  }

  return (
    <>
      <div className="card-study-preview-dialog-header">
        <span className="card-study-preview-dialog-title">{title}</span>
        <div className="card-study-preview-dialog-header-actions">
          <div className="card-study-preview-controls">
            {showOrdPicker ? (
              activeOrds.length > ORD_CHIP_LIMIT ? (
                // Too many numbers for a row of buttons: step through them.
                <div className="card-study-preview-ord" role="group" aria-label="Preview card">
                  {(() => {
                    const index = Math.max(0, activeOrds.indexOf(activeOrd));
                    const go = (step: number) => {
                      const next = activeOrds[(index + step + activeOrds.length) % activeOrds.length]!;
                      if (card.type === "cloze") setClozeOrd(next);
                      else setOcclusionOrd(next);
                    };
                    return (
                      <>
                        <button type="button" className="card-study-preview-ord-btn" aria-label="Previous card" onClick={() => go(-1)}>
                          <i className="ri-arrow-left-s-line" aria-hidden />
                        </button>
                        <span className="card-study-preview-ord-count" aria-live="polite">
                          {card.type === "cloze" ? `C${activeOrd}` : `Mask ${activeOrd}`}
                          <span> of {activeOrds.length}</span>
                        </span>
                        <button type="button" className="card-study-preview-ord-btn" aria-label="Next card" onClick={() => go(1)}>
                          <i className="ri-arrow-right-s-line" aria-hidden />
                        </button>
                      </>
                    );
                  })()}
                </div>
              ) : (
                <div className="card-study-preview-ord" role="group" aria-label="Preview mask">
                  {activeOrds.map((ord) => (
                    <button
                      key={ord}
                      type="button"
                      className={`card-study-preview-ord-btn${ord === activeOrd ? " is-active" : ""}`}
                      onClick={() =>
                        card.type === "cloze" ? setClozeOrd(ord) : setOcclusionOrd(ord)
                      }
                      aria-pressed={ord === activeOrd}
                    >
                      {card.type === "cloze" ? `C${ord}` : ord}
                    </button>
                  ))}
                </div>
              )
            ) : null}
          </div>
          <button
            type="button"
            className="card-study-preview-close"
            onClick={onClose}
            aria-label="Close preview"
          >
            <i className="ri-close-line" />
          </button>
        </div>
      </div>

      <div className="card-study-preview-dialog-body">
        <div className="card-study-preview-face">
          <div className="card-study-preview-question">{renderQuestion()}</div>
          {renderAnswer()}
        </div>
        {/* Tags sit below the scrollable face (same as Study), not between Q/A. */}
        {card.tags && card.tags.length > 0 ? <StudyCardTags tags={card.tags} /> : null}
        <div className="card-study-preview-dock">
          {canReveal && stepping ? (
            <>
              <button type="button" className="card-study-preview-show-btn" onClick={revealNext}>
                Reveal next
                <span className="card-study-preview-step-count">
                  {shownBlanks + 1} of {stepTotal}
                </span>
                <kbd className="dh-kbd">Space</kbd>
              </button>
              <button type="button" className="card-study-preview-show-all" onClick={() => setRevealed(true)}>
                Show all
              </button>
            </>
          ) : canReveal ? (
            <button
              type="button"
              className={`card-study-preview-show-btn${revealed ? " is-revealed" : ""}`}
              onClick={toggleReveal}
            >
              {revealed ? "Hide answer" : "Show answer"}
              <kbd className="dh-kbd">Space</kbd>
            </button>
          ) : (
            <span className="card-study-preview-hint">Add card content to preview</span>
          )}
          {dockExtra}
        </div>
      </div>
    </>
  );
}
