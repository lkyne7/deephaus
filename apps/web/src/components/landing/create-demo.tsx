"use client";

import { useEffect, useRef, useState } from "react";
import { useInView, useReducedMotion } from "motion/react";
import { CARD_MODEL_NAME } from "@deephaus/shared";

/**
 * The Create page, playing by itself, in three requests:
 *
 * 1. A lecture is attached and "Make cards from this lecture" is sent. The
 *    deck is named and the cards arrive beside the chat as they are written,
 *    newest first, the way the real page shows them.
 * 2. A figure from the lecture is put on one of the cards.
 * 3. A suggestion is taken: "Check the cards for problems". The check finds a
 *    card that gives its own answer away and rewrites it.
 *
 * It is a picture of the app, so nothing in it can be pressed. The window
 * keeps one height throughout: the chat scrolls up as it grows, as the real
 * one does, so the page never moves.
 */

const SOURCE = "neuro_lecture_04.pdf";
const REQUEST = "Make cards from this lecture";
const FIGURE_REQUEST = "Put the graph from slide 9 on the refractory card";
const CHECK_REQUEST = "Check the cards for problems";
const DECK = "Action potentials";
const TAG = "action-potential";

type DemoCard = { id: string; text: string; answer?: string };

/**
 * In the order they are written; the list shows them newest first. Braces mark
 * the blank in a fill-in card, and `answer` makes it a front and back.
 */
const CARDS: DemoCard[] = [
  { id: "threshold", text: "An action potential fires once the membrane depolarizes past about {−55 mV}." },
  { id: "resting", text: "What is the resting membrane potential of a typical neuron?", answer: "About −70 mV" },
  { id: "potassium", text: "Repolarization begins when voltage-gated {potassium} channels open." },
  { id: "refractory", text: "During the {absolute refractory period}, a second action potential cannot fire." },
  // The check in the third request finds this one: "Na⁺" names the hidden ion.
  { id: "sodium", text: "Voltage-gated {sodium} channels open first, and Na⁺ rushes into the cell." },
  { id: "myelin", text: "Myelin speeds conduction by letting the impulse jump between {nodes of Ranvier}." },
];

const FIGURE_CARD = "refractory";
const CHECKED_CARD = "sodium";
const CHECKED_TEXT = "Voltage-gated {sodium} channels open first, and positive ions rush into the cell.";

const FIRST_SUGGESTIONS = ["Make 10 more on synapses", CHECK_REQUEST];

type Stage = "compose" | "reading" | "writing" | "done";
/** The second and third requests: not yet sent, working, or answered. */
type Step = "idle" | "typing" | "working" | "done";

const RAIL_ICONS = [
  "ri-search-line",
  "ri-home-5-line",
  "ri-add-circle-fill",
  "ri-folder-line",
  "ri-stack-line",
  "ri-calendar-event-line",
  "ri-bar-chart-2-line",
];

export function CreateDemo() {
  const reducedMotion = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.3 });

  // What is in the composer, and how much of it has been typed.
  const [draft, setDraft] = useState(REQUEST);
  const [typed, setTyped] = useState(0);
  const [stage, setStage] = useState<Stage>("compose");
  const [written, setWritten] = useState(0);
  const [suggested, setSuggested] = useState(false);
  const [figure, setFigure] = useState<Step>("idle");
  const [check, setCheck] = useState<Step>("idle");
  const [chipPressed, setChipPressed] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (reducedMotion) {
      // One still frame: the whole run, finished.
      setStage("done");
      setWritten(CARDS.length);
      setFigure("done");
      setCheck("done");
      return;
    }
    if (!inView) return;

    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        timers.push(setTimeout(resolve, ms));
      });
    const type = async (text: string) => {
      setDraft(text);
      for (let i = 1; i <= text.length && !cancelled; i++) {
        setTyped(i);
        await wait(text[i - 1] === " " ? 62 : 34);
      }
      await wait(420);
      setTyped(0);
    };

    (async () => {
      while (!cancelled) {
        setLeaving(false);
        setDraft(REQUEST);
        setTyped(0);
        setStage("compose");
        setWritten(0);
        setSuggested(false);
        setFigure("idle");
        setCheck("idle");
        setChipPressed(false);
        await wait(900);

        // 1. Cards from the lecture.
        await type(REQUEST);
        if (cancelled) return;
        setStage("reading");
        await wait(1300);
        if (cancelled) return;
        setStage("writing");
        for (let i = 1; i <= CARDS.length && !cancelled; i++) {
          await wait(i === 1 ? 420 : 480);
          setWritten(i);
        }
        await wait(600);
        if (cancelled) return;
        setStage("done");
        await wait(800);
        if (cancelled) return;
        setSuggested(true);
        await wait(1800);
        if (cancelled) return;

        // 2. A figure from the lecture onto a card.
        setSuggested(false);
        setFigure("typing");
        await type(FIGURE_REQUEST);
        if (cancelled) return;
        setFigure("working");
        await wait(1700);
        if (cancelled) return;
        setFigure("done");
        await wait(1500);
        if (cancelled) return;

        // 3. A suggestion taken: check the cards.
        setSuggested(true);
        await wait(1100);
        if (cancelled) return;
        setChipPressed(true);
        await wait(260);
        if (cancelled) return;
        setSuggested(false);
        setChipPressed(false);
        setCheck("working");
        await wait(1900);
        if (cancelled) return;
        setCheck("done");

        await wait(4800);
        if (cancelled) return;
        setLeaving(true);
        await wait(420);
      }
    })();

    return () => {
      cancelled = true;
      timers.forEach(clearTimeout);
    };
  }, [inView, reducedMotion]);

  const sent = stage !== "compose";
  const named = written > 0;
  const firstDone = stage === "done";
  const checked = check === "done";
  // Newest first, as the cards panel sorts them.
  const shown = CARDS.slice(0, written).reverse();
  const suggestions = figure === "done" ? [CHECK_REQUEST, "Make 10 more on synapses"] : FIRST_SUGGESTIONS;

  return (
    <div
      ref={ref}
      className="lp-cr-fit"
      role="img"
      data-nosnippet
      aria-label="The Create page. A lecture PDF is attached with the request “Make cards from this lecture”, and six flashcards appear beside the chat as they are written. Next, a graph from the lecture is added to one card. Then “Check the cards for problems” finds a card that gives its answer away and rewrites it."
    >
      <div className={`lp-cr${leaving ? " is-leaving" : ""}`} aria-hidden>
        <div className="lp-cr-rail">
          <i className="ri-layout-left-line" />
          {RAIL_ICONS.map((icon) => (
            <i key={icon} className={`${icon}${icon === "ri-add-circle-fill" ? " is-current" : ""}`} />
          ))}
        </div>

        <div className="lp-cr-chat">
          <div className="lp-cr-head">
            <span className="lp-cr-deck">
              <i className="ri-folder-line" />
              <span key={named ? "named" : "new"} className="lp-cr-deck-name">
                {named ? DECK : "New deck"}
              </span>
              <i className="ri-arrow-down-s-line" />
            </span>
            <span className="lp-cr-head-action">
              <i className="ri-add-line" />
              Add a source
            </span>
          </div>

          <div className="lp-cr-thread">
            <div className="lp-cr-thread-in">
              {sent ? (
                <>
                  <div className="lp-cr-user">
                    <span className="lp-cr-file">
                      <i className="ri-file-pdf-2-line" />
                      {SOURCE}
                    </span>
                    <span className="lp-cr-bubble">{REQUEST}</span>
                  </div>

                  <div className="lp-cr-status" key={stage}>
                    {stage === "reading" ? (
                      <span className="lp-cr-shimmer">Reading {SOURCE}</span>
                    ) : stage === "writing" ? (
                      <span className="lp-cr-shimmer">Writing cards{written > 0 ? ` · ${written}` : ""}</span>
                    ) : (
                      <>
                        Named the deck, wrote {CARDS.length} cards
                        <i className="ri-arrow-down-s-line" />
                      </>
                    )}
                  </div>

                  {firstDone ? (
                    <div className="lp-cr-reply">
                      <p>
                        I named the deck &ldquo;{DECK}&rdquo; and wrote six cards from the lecture: the firing
                        threshold, the sodium and potassium channels, the resting potential, the refractory period and
                        myelin.
                      </p>
                      <span className="lp-cr-added">Added {CARDS.length} cards</span>
                    </div>
                  ) : null}
                </>
              ) : null}

              {figure === "working" || figure === "done" ? (
                <>
                  <div className="lp-cr-user lp-cr-user--later">
                    <span className="lp-cr-bubble">{FIGURE_REQUEST}</span>
                  </div>
                  <div className="lp-cr-status" key={`figure-${figure}`}>
                    {figure === "working" ? (
                      <span className="lp-cr-shimmer">Finding figures in {SOURCE}</span>
                    ) : (
                      <>
                        Added a figure to 1 card
                        <i className="ri-arrow-down-s-line" />
                      </>
                    )}
                  </div>
                  {figure === "done" ? (
                    <div className="lp-cr-reply">
                      <p>The graph from slide 9 is on the refractory period card, with the period shaded.</p>
                    </div>
                  ) : null}
                </>
              ) : null}

              {check !== "idle" ? (
                <>
                  <div className="lp-cr-user lp-cr-user--later">
                    <span className="lp-cr-bubble">{CHECK_REQUEST}</span>
                  </div>
                  <div className="lp-cr-status" key={`check-${check}`}>
                    {check === "working" ? (
                      <span className="lp-cr-shimmer">Checking {CARDS.length} cards</span>
                    ) : (
                      <>
                        Checked {CARDS.length} cards, edited 1
                        <i className="ri-arrow-down-s-line" />
                      </>
                    )}
                  </div>
                  {checked ? (
                    <div className="lp-cr-reply">
                      <p>
                        One card gave its answer away: &ldquo;Na⁺&rdquo; named the hidden ion. I changed it to
                        &ldquo;positive ions&rdquo;. The other five look good.
                      </p>
                    </div>
                  ) : null}
                </>
              ) : null}

              {suggested ? (
                <div className="lp-cr-suggestions">
                  {suggestions.map((label) => (
                    <span
                      key={label}
                      className={`lp-cr-suggestion${chipPressed && label === CHECK_REQUEST ? " is-pressed" : ""}`}
                    >
                      {label}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="lp-cr-composer">
            {!sent ? (
              <span className="lp-cr-file lp-cr-file--attached">
                <i className="ri-file-pdf-2-line" />
                {SOURCE}
              </span>
            ) : null}
            <p className={`lp-cr-input${typed > 0 ? " has-text" : ""}`}>
              {typed > 0 ? (
                <>
                  {draft.slice(0, typed)}
                  <span className="lp-cr-caret" />
                </>
              ) : sent ? (
                "Ask for more cards, or to fix, find or check them…"
              ) : (
                "Ask for cards on anything, or add a source…"
              )}
            </p>
            <div className="lp-cr-composer-row">
              <span className="lp-cr-add">
                <i className="ri-add-line" />
              </span>
              <span className="lp-cr-model">
                <i className="ri-equalizer-line" />
                <span>{CARD_MODEL_NAME} · Medium</span>
                <i className="ri-arrow-down-s-line" />
              </span>
              <i className="ri-mic-line lp-cr-mic" />
              <span className={`lp-cr-send${typed > 0 ? " is-ready" : ""}`}>
                <i className="ri-arrow-up-line" />
              </span>
            </div>
          </div>
        </div>

        <div className="lp-cr-cards">
          <div className="lp-cr-cards-head">
            <span className="lp-cr-search">
              <i className="ri-search-line" />
              {written > 0 ? `Search ${written} card${written === 1 ? "" : "s"}` : "Search cards"}
            </span>
            <span className="lp-cr-button">
              <i className="ri-add-line" />
              Card
            </span>
            <span className="lp-cr-button lp-cr-button--primary">Study</span>
          </div>
          <div className="lp-cr-filters">
            <span className="lp-cr-filter">
              <i className="ri-sort-desc" />
              Newest first
              <i className="ri-arrow-down-s-line" />
            </span>
            <span className="lp-cr-filter">
              <i className="ri-price-tag-3-line" />
              All tags
              <i className="ri-arrow-down-s-line" />
            </span>
          </div>

          <div className="lp-cr-list">
            {written === 0 ? <p className="lp-cr-empty">Cards appear here as they are written.</p> : null}
            {shown.map((card) => {
              const withFigure = card.id === FIGURE_CARD && figure === "done";
              const rewritten = card.id === CHECKED_CARD && checked;
              const working =
                (card.id === FIGURE_CARD && figure === "working") || (card.id === CHECKED_CARD && check === "working");
              return (
                <div
                  className={`lp-cr-card${working ? " is-working" : ""}${rewritten ? " is-edited" : ""}`}
                  key={card.id}
                >
                  <div className="lp-cr-card-inner">
                    <div className="lp-cr-card-row">
                      <div className="lp-cr-card-body">
                        <p className="lp-cr-card-text" key={rewritten ? "after" : "before"}>
                          <ClozeText text={rewritten ? CHECKED_TEXT : card.text} />
                        </p>
                        {card.answer ? <p className="lp-cr-card-answer">{card.answer}</p> : null}
                        <span className="lp-cr-card-meta">
                          {card.answer ? "Front and Back" : "Fill-in-the-Blank"} · {TAG}
                          {rewritten ? <span className="lp-cr-card-edited"> · Edited</span> : null}
                        </span>
                      </div>
                      {withFigure ? <RefractoryGraph /> : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The figure the second request puts on a card: an action potential over
 * time, with the absolute refractory period shaded.
 */
function RefractoryGraph() {
  return (
    <span className="lp-cr-figure">
      <svg viewBox="0 0 88 60" width="88" height="60">
        <rect className="lp-cr-figure-band" x="31" y="6" width="17" height="48" rx="2" />
        <line className="lp-cr-figure-axis" x1="8" y1="44" x2="84" y2="44" />
        <path
          className="lp-cr-figure-line"
          d="M8 44 H26 C29 44 30 40 31 36 L35 10 C36 7 38 7 39 10 L45 46 C46 50 48 51 52 50 C58 48 62 45 66 44 H84"
        />
        <line className="lp-cr-figure-threshold" x1="8" y1="36" x2="84" y2="36" />
      </svg>
    </span>
  );
}

/** A card's sentence, with each `{blank}` shown the way the cards list shows it. */
function ClozeText({ text }: { text: string }) {
  return (
    <>
      {text.split(/[{}]/).map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className="lp-cr-cloze">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
