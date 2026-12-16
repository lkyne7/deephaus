"use client";

import { useEffect, useRef, useState } from "react";
import { m, useInView, useReducedMotion } from "motion/react";
import "./study-deck.css";

/**
 * A stack of cards being studied, with the answer buttons under it. It plays
 * on its own and takes no input: a card is shown, answered and graded, then
 * leaves and the next one comes forward. Cards leave the way a swipe sends
 * them in the phone app: Again to the left, every other grade to the right.
 */

type GradeKey = "again" | "hard" | "good" | "easy";

type DeckCard = {
  deck: string;
  /** Braces mark the word a fill-in-the-blank card hides. */
  question: string;
  answer?: string;
  grade: GradeKey;
  intervals: [string, string, string, string];
};

const CARDS: DeckCard[] = [
  {
    deck: "Pharmacology",
    question: "Which drug class do names ending in “-pril” belong to?",
    answer: "ACE inhibitors",
    grade: "good",
    intervals: ["10m", "2d", "4d", "9d"],
  },
  {
    deck: "Spanish",
    question: "aprovechar",
    answer: "to make the most of",
    grade: "easy",
    intervals: ["10m", "5d", "12d", "26d"],
  },
  {
    deck: "Cell biology",
    question: "ATP synthase is driven by a {proton} gradient.",
    grade: "again",
    intervals: ["1m", "6m", "10m", "4d"],
  },
  {
    deck: "World history",
    question: "Which treaty ended the Thirty Years’ War?",
    answer: "The Peace of Westphalia",
    grade: "good",
    intervals: ["10m", "1d", "3d", "7d"],
  },
];

const GRADES: { key: GradeKey; label: string }[] = [
  { key: "again", label: "Again" },
  { key: "hard", label: "Hard" },
  { key: "good", label: "Good" },
  { key: "easy", label: "Easy" },
];

type Phase = "question" | "answer" | "graded";
type Bezier = [number, number, number, number];

const SETTLE: Bezier = [0.22, 1, 0.36, 1];
const DRIFT: Bezier = [0.4, 0, 0.2, 1];
/** Gathers speed without the standing start of an ease-in. */
const SWEEP: Bezier = [0.3, 0.2, 0.8, 0.6];

/** Where a card rests, counted back from the front of the stack. */
const SLOTS = [
  { x: 0, y: 0, rotate: 0, scale: 1, opacity: 1 },
  { x: 0, y: -15, rotate: 0, scale: 0.945, opacity: 0.86 },
  { x: 0, y: -29, rotate: 0, scale: 0.89, opacity: 0.62 },
];

/** Again goes left and every other grade goes right, as a swipe does in the phone app. */
const side = (grade: GradeKey) => (grade === "again" ? -1 : 1);

/** A graded card is picked up a touch, straight up, so nothing has to stop and restart... */
const LIFTED = { ...SLOTS[0], y: -4, scale: 1.012, transition: { duration: 0.16, ease: DRIFT } };

/** ...then leaves to its side in one sweep that is already moving when it starts. */
function leave(grade: GradeKey) {
  return {
    x: side(grade) * 540,
    y: 16,
    rotate: side(grade) * 10,
    opacity: 0,
    transition: {
      duration: 0.4,
      ease: SWEEP,
      opacity: { duration: 0.22, delay: 0.14, ease: "linear" as const },
    },
  };
}

/** Out of sight behind the stack: where a card waits before it comes back in. */
const BEHIND = { x: 0, y: -40, rotate: 0, scale: 0.84, opacity: 0 };

/**
 * A card that has gone comes back in at the back of the stack: it is put
 * behind the stack while hidden (each value's first keyframe), then rises
 * into the last slot.
 */
const RETURNING = {
  x: [BEHIND.x, SLOTS[2].x],
  y: [BEHIND.y, SLOTS[2].y],
  rotate: [BEHIND.rotate, SLOTS[2].rotate],
  scale: [BEHIND.scale, SLOTS[2].scale],
  opacity: [BEHIND.opacity, SLOTS[2].opacity],
};

function CardText({ text, revealed }: { text: string; revealed: boolean }) {
  return (
    <>
      {text.split(/(\{[^}]+\})/).map((part, i) =>
        part.startsWith("{") ? (
          <span className="lp-deck-blank" data-revealed={revealed || undefined} key={i}>
            {part.slice(1, -1)}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function StudyDeck({ className }: { className?: string }) {
  const reducedMotion = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.4 });
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("question");
  const [pressed, setPressed] = useState(false);

  useEffect(() => {
    if (reducedMotion) {
      // One still frame: the answer showing, ready to grade.
      setPhase("answer");
      return;
    }
    if (!inView) return;
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        timers.push(setTimeout(resolve, ms));
      });

    (async () => {
      while (!cancelled) {
        setPhase("question");
        setPressed(false);
        await wait(1400);
        if (cancelled) return;
        setPressed(true);
        await wait(140);
        if (cancelled) return;
        setPressed(false);
        setPhase("answer");
        await wait(1450);
        if (cancelled) return;
        setPhase("graded");
        await wait(180);
        if (cancelled) return;
        setStep((s) => s + 1);
        setPhase("question");
        await wait(480);
      }
    })();

    return () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
    };
  }, [inView, reducedMotion]);

  const front = CARDS[step % CARDS.length];
  const revealed = phase !== "question";
  const graded = phase === "graded" ? front.grade : null;

  return (
    <div
      ref={ref}
      className={className ? `lp-deck ${className}` : "lp-deck"}
      role="img"
      data-nosnippet
      aria-label="A flashcard study session: each card is answered and rated, and Dekki brings it back right before it would be forgotten."
    >
      <div className="lp-deck-body" aria-hidden>
        <div className="lp-deck-stack">
          {/*
            The four cards stay mounted and move between places, so none is
            ever rebuilt mid-move: 0 is the front, 1 and 2 wait behind it, and
            3 is the card that has just been graded, leaving to its side (or,
            before the first grade, waiting out of sight).
          */}
          {CARDS.map((card, index) => {
            const place = (index - (step % CARDS.length) + CARDS.length) % CARDS.length;
            const isFront = place === 0;
            const open = isFront && revealed;
            const target =
              place === 3
                ? step === 0
                  ? BEHIND
                  : leave(card.grade)
                : place === 2 && step > 0
                  ? RETURNING
                  : isFront && graded
                    ? LIFTED
                    : SLOTS[place];
            return (
              <m.div
                key={card.deck}
                className="lp-deck-card"
                data-grade={isFront && graded ? graded : undefined}
                // The leaving card passes over the stack; the rest stack front to back.
                style={{ zIndex: place === 3 ? 9 : 3 - place }}
                initial={false}
                animate={target}
                transition={{ duration: 0.48, ease: SETTLE }}
              >
                <m.div
                  className="lp-deck-face"
                  initial={false}
                  animate={{ opacity: isFront ? 1 : 0 }}
                  transition={{ duration: 0.28, ease: DRIFT, delay: isFront ? 0.16 : 0 }}
                >
                  <span className="lp-deck-label">{card.deck}</span>
                  <p className="lp-deck-question">
                    <CardText text={card.question} revealed={open} />
                  </p>
                  {card.answer ? (
                    <div className="lp-deck-answer" data-open={open || undefined}>
                      <div className="lp-deck-answer-in">
                        <span className="lp-deck-rule" />
                        <p>{card.answer}</p>
                      </div>
                    </div>
                  ) : null}
                </m.div>
              </m.div>
            );
          })}
        </div>

        <div className="lp-deck-bar" data-phase={revealed ? "grades" : "show"}>
          <span className="lp-deck-show" data-pressed={pressed || undefined}>
            Show answer
          </span>
          <div className="lp-deck-grades">
            {GRADES.map((grade, i) => (
              <span
                className={`lp-deck-grade lp-deck-grade--${grade.key}`}
                data-chosen={graded === grade.key || undefined}
                key={grade.key}
              >
                {grade.label}
                <small>{front.intervals[i]}</small>
                <i />
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
