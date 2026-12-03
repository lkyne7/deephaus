"use client";

import { useState } from "react";
import type {
  AgentCardText,
  AgentPickItem,
  AgentPickList,
  AgentPickListKind,
  AgentProposal,
  AgentQuestion,
  AgentReview,
  AgentTask,
} from "@deephaus/shared";

/** What the person decided about a proposal, or that applying it failed. */
export type AgentProposalState = "accepted" | "skipped" | "failed";

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

/**
 * Card text as one plain line: tags gone, each cloze shown as its answer in
 * square brackets, runs of whitespace collapsed.
 */
export function plainCardText(text: string | null): string {
  if (!text) return "";
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g, "[$1]")
    .replace(/\s+/g, " ")
    .trim();
}

/** The side a card asks with: the cloze sentence, or the question. */
function mainText(card: AgentCardText): string {
  return plainCardText(card.type === "cloze" ? card.cloze_text : card.front);
}

/** The other side: a cloze's extra, or the answer. */
function secondText(card: AgentCardText): string {
  return plainCardText(card.type === "cloze" ? card.extra : card.back);
}

function toggled(set: ReadonlySet<number>, index: number): Set<number> {
  const next = new Set(set);
  if (next.has(index)) next.delete(index);
  else next.add(index);
  return next;
}

function cardCount(count: number): string {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

/* --- Question ------------------------------------------------------------ */

function OptionText({ option }: { option: AgentQuestion["options"][number] }) {
  return (
    <span className="dhc-ask__text">
      <span className="dhc-ask__label">{option.label}</span>
      {option.detail ? <span className="dhc-ask__detail">{option.detail}</span> : null}
    </span>
  );
}

/**
 * Tappable answers to a question the assistant asked. The reply above already
 * says the question, so this shows only the options. One tap answers, or with
 * `multi` the person ticks several and sends them together.
 */
export function QuestionCard({
  question,
  disabled,
  onAnswer,
}: {
  question: AgentQuestion;
  disabled?: boolean;
  /** Send the answer as the next message. */
  onAnswer: (text: string) => void;
}) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set());
  const chosen = question.options.filter((_, index) => picked.has(index));
  return (
    <div className="dhc-ask" role="group" aria-label={question.question || "Question"}>
      <ul className="dhc-ask__list">
        {question.options.map((option, index) => (
          <li key={index}>
            {question.multi ? (
              <label className="dhc-ask__option">
                <input
                  type="checkbox"
                  checked={picked.has(index)}
                  disabled={disabled}
                  onChange={() => setPicked((prev) => toggled(prev, index))}
                />
                <OptionText option={option} />
              </label>
            ) : (
              <button
                type="button"
                className="dhc-ask__option"
                disabled={disabled}
                onClick={() => onAnswer(option.label)}
              >
                <OptionText option={option} />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="dhc-ask__foot">
        <span>Or type your own answer below.</span>
        {question.multi ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={disabled || chosen.length === 0}
            onClick={() => onAnswer(chosen.map((option) => option.label).join(", "))}
          >
            Send
          </button>
        ) : null}
      </div>
    </div>
  );
}

/* --- Pick list ----------------------------------------------------------- */

const PICK_ICONS: Record<AgentPickListKind, string> = {
  glossary: "ri-book-2-line",
  objectives: "ri-focus-3-line",
  exam_topics: "ri-file-list-3-line",
  tables: "ri-table-line",
  worked_examples: "ri-calculator-line",
};

type PickStatus = NonNullable<AgentPickItem["status"]>;

const STATUS_MARKS: Record<PickStatus, { icon: string; label: string }> = {
  covered: { icon: "ri-checkbox-circle-fill", label: "Covered" },
  partial: { icon: "ri-contrast-2-line", label: "Partly covered" },
  missing: { icon: "ri-close-circle-line", label: "Not covered" },
};

/** How many numbers of covering cards a row lists before "+N". */
const CARD_NUMBERS_SHOWN = 6;

/** What starts ticked: the gaps when the list was checked against the deck, else everything. */
function defaultPicks(items: AgentPickItem[]): Set<number> {
  const checked = items.some((item) => item.status);
  return new Set(
    items
      .map((_, index) => index)
      .filter((index) => !checked || items[index]!.status === "partial" || items[index]!.status === "missing"),
  );
}

/** "cards 3, 7, 12" for an item the deck already covers, or "" when none are known. */
function coveringCards(item: AgentPickItem): string {
  if (!item.cards?.length || (item.status !== "covered" && item.status !== "partial")) return "";
  const more = item.cards.length - CARD_NUMBERS_SHOWN;
  const numbers = item.cards.slice(0, CARD_NUMBERS_SHOWN).join(", ");
  return `${item.cards.length === 1 ? "card" : "cards"} ${numbers}${more > 0 ? ` +${more}` : ""}`;
}

/** "12 covered · 3 partly · 5 not covered", leaving out the empty groups. */
function coverageSummary(items: AgentPickItem[]): string {
  const count = (status: PickStatus) => items.filter((item) => item.status === status).length;
  const parts: Array<[number, string]> = [
    [count("covered"), "covered"],
    [count("partial"), "partly"],
    [count("missing"), "not covered"],
  ];
  return parts
    .filter(([total]) => total > 0)
    .map(([total, word]) => `${total} ${word}`)
    .join(" · ");
}

/**
 * Things the assistant found for the person to pick from (a source's terms, a
 * syllabus checked against the deck, exam topics), as a checklist like the
 * source outline: tick some, press the button, and they go back as a message.
 */
export function PickListCard({
  list,
  used,
  disabled,
  onUse,
}: {
  list: AgentPickList;
  /** The picks were already sent, so the list is only a record now. */
  used?: boolean;
  disabled?: boolean;
  onUse: (items: AgentPickItem[]) => void;
}) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => defaultPicks(list.items));
  const chosen = list.items.filter((_, index) => picked.has(index));
  const allPicked = list.items.length > 0 && chosen.length === list.items.length;
  const locked = Boolean(used || disabled);
  const summary = coverageSummary(list.items);
  return (
    <div className="dhc-picklist" role="group" aria-label={list.title}>
      <div className="dhc-picklist__head">
        <i className={PICK_ICONS[list.kind]} aria-hidden />
        <span className="dhc-picklist__title">{list.title}</span>
        {list.items.length > 1 && !used ? (
          <button
            type="button"
            className="dhc-link"
            disabled={disabled}
            onClick={() => setPicked(allPicked ? new Set() : new Set(list.items.map((_, index) => index)))}
          >
            {allPicked ? "Clear" : "Select all"}
          </button>
        ) : null}
      </div>
      {list.note ? <p className="dhc-picklist__note">{list.note}</p> : null}
      {summary ? <p className="dhc-picklist__summary">{summary}</p> : null}
      <ul className="dhc-picklist__list">
        {list.items.map((item, index) => {
          const mark = item.status ? STATUS_MARKS[item.status] : null;
          const detail = [coveringCards(item), item.detail].filter(Boolean).join(" · ");
          return (
            <li key={index}>
              <label>
                <input
                  type="checkbox"
                  checked={picked.has(index)}
                  disabled={locked}
                  onChange={() => setPicked((prev) => toggled(prev, index))}
                />
                {mark ? (
                  <i
                    className={`${mark.icon} dhc-picklist__status is-${item.status}`}
                    role="img"
                    aria-label={mark.label}
                  />
                ) : null}
                <span className="dhc-picklist__name">
                  <span className="dhc-picklist__label">{item.label}</span>
                  {detail ? <span className="dhc-picklist__detail">{detail}</span> : null}
                </span>
                {item.count && item.count > 1 ? (
                  <span className="dhc-picklist__count">
                    {list.kind === "exam_topics" ? `×${item.count}` : item.count}
                  </span>
                ) : null}
              </label>
            </li>
          );
        })}
      </ul>
      <div className="dhc-picklist__foot">
        <span>
          {used
            ? "Sent"
            : chosen.length === 0
              ? "Pick what to make cards for."
              : `${chosen.length} of ${list.items.length} picked`}
        </span>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={locked || chosen.length === 0}
          onClick={() => onUse(chosen)}
        >
          {list.action}
        </button>
      </div>
    </div>
  );
}

/* --- Review -------------------------------------------------------------- */

const EDIT_FIELDS = [
  { key: "front", label: "Question" },
  { key: "back", label: "Answer" },
  { key: "cloze_text", label: "Text" },
  { key: "extra", label: "Extra" },
] as const;

type FieldDiff = { label: string; before: string; after: string };

/** The fields an edit changes. With no "before" to compare, every field it sets. */
function editDiffs(
  before: AgentCardText | undefined,
  after: Extract<AgentProposal["change"], { kind: "edit" }>["after"],
): FieldDiff[] {
  return EDIT_FIELDS.map(({ key, label }) => ({
    label,
    before: before ? plainCardText(before[key]) : "",
    after: plainCardText(after[key]),
  })).filter((diff) => (before ? diff.before !== diff.after : diff.after !== ""));
}

/** What accepting the proposal does to the card, old text struck through above the new. */
function ProposalChange({ proposal }: { proposal: AgentProposal }) {
  const { change, before } = proposal;
  const old = before ? mainText(before) : "";
  if (change.kind === "edit") {
    const diffs = editDiffs(before, change.after);
    if (diffs.length === 0) return null;
    return (
      <div className="dhc-review__change">
        {diffs.map((diff) => (
          <div key={diff.label} className="dhc-review__diff">
            {diffs.length > 1 ? <span className="dhc-review__field">{diff.label}</span> : null}
            {diff.before ? <del className="dhc-review__old">{diff.before}</del> : null}
            {diff.after ? <ins className="dhc-review__new">{diff.after}</ins> : null}
          </div>
        ))}
      </div>
    );
  }
  if (change.kind === "replace") {
    return (
      <div className="dhc-review__change">
        {old ? <del className="dhc-review__old">{old}</del> : null}
        <span className="dhc-review__field">Becomes {cardCount(change.cards.length)}:</span>
        <ol className="dhc-review__cards">
          {change.cards.map((card, index) => {
            const second = secondText(card);
            return (
              <li key={index}>
                <span className="dhc-review__new">{mainText(card)}</span>
                {second ? <span className="dhc-review__second">{second}</span> : null}
              </li>
            );
          })}
        </ol>
      </div>
    );
  }
  return (
    <div className="dhc-review__change dhc-review__change--tagged">
      <span className="dhc-review__tag">{change.kind === "delete" ? "Delete" : "Suspend"}</span>
      {old ? <span className="dhc-review__text">{old}</span> : null}
    </div>
  );
}

function ProposalRow({
  proposal,
  state,
  applying,
  disabled,
  onAccept,
  onSkip,
}: {
  proposal: AgentProposal;
  state: AgentProposalState | undefined;
  applying: boolean;
  disabled?: boolean;
  onAccept: () => void;
  onSkip: () => void;
}) {
  const working = (
    <span className="dhc-review__applying" role="status">
      <span className="dh-spinner" aria-hidden />
      Applying…
    </span>
  );
  // Decided: one line, so a long review shrinks as the person works through it.
  if (state) {
    return (
      <li className="dhc-review__item is-decided" data-state={state}>
        <span className="dhc-review__summary">
          <span className="dhc-review__target">{proposal.target}</span> · {proposal.title}
        </span>
        {applying ? (
          working
        ) : state === "accepted" ? (
          <span className="dhc-review__state is-accepted">
            <i className="ri-check-line" aria-hidden />
            Accepted
          </span>
        ) : state === "skipped" ? (
          <span className="dhc-review__state">Skipped</span>
        ) : (
          <span className="dhc-review__state is-failed">
            {"Couldn't apply"}
            <button
              type="button"
              className="dhc-link"
              disabled={disabled}
              aria-label={`Retry change to ${proposal.target}`}
              onClick={onAccept}
            >
              Retry
            </button>
          </span>
        )}
      </li>
    );
  }
  return (
    <li className="dhc-review__item">
      <div className="dhc-review__top">
        <span className="dhc-review__summary">
          <span className="dhc-review__target">{proposal.target}</span> · {proposal.title}
        </span>
        {proposal.labels?.map((label) => (
          <span key={label} className="dhc-review__label">
            {label}
          </span>
        ))}
      </div>
      {proposal.reason ? <p className="dhc-review__reason">{proposal.reason}</p> : null}
      <ProposalChange proposal={proposal} />
      {proposal.evidence ? (
        <blockquote className="dhc-review__evidence">From your source: “{proposal.evidence}”</blockquote>
      ) : null}
      <div className="dhc-review__actions">
        {applying ? (
          working
        ) : (
          <>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={disabled}
              aria-label={`Accept change to ${proposal.target}`}
              onClick={onAccept}
            >
              Accept
            </button>
            <button
              type="button"
              className="dhc-link"
              disabled={disabled}
              aria-label={`Skip change to ${proposal.target}`}
              onClick={onSkip}
            >
              Skip
            </button>
          </>
        )}
      </div>
    </li>
  );
}

/** "4 accepted · 1 skipped" once every proposal is decided. */
function decidedSummary(states: AgentProposalState[]): string {
  const count = (state: AgentProposalState) => states.filter((value) => value === state).length;
  const parts: Array<[number, string]> = [
    [count("accepted"), "accepted"],
    [count("skipped"), "skipped"],
    [count("failed"), "couldn't apply"],
  ];
  return parts
    .filter(([total]) => total > 0)
    .map(([total, word]) => `${total} ${word}`)
    .join(" · ");
}

/**
 * Changes the assistant suggests, each shown as a small before and after for
 * the person to accept or skip, one at a time or all together. Nothing changes
 * until they accept. The parent keeps what was decided, so it survives a reload.
 */
export function ReviewCard({
  review,
  state,
  applying,
  disabled,
  onAccept,
  onSkip,
}: {
  review: AgentReview;
  /** What was decided, by proposal id. A proposal with no entry is still open. */
  state: Record<string, AgentProposalState>;
  /** Proposals being applied right now. */
  applying?: ReadonlySet<string>;
  disabled?: boolean;
  onAccept: (ids: string[]) => void;
  onSkip: (ids: string[]) => void;
}) {
  const open = review.proposals
    .filter((proposal) => !state[proposal.id] && !applying?.has(proposal.id))
    .map((proposal) => proposal.id);
  const states = review.proposals.map((proposal) => state[proposal.id]);
  const decided = states.filter((value): value is AgentProposalState => Boolean(value));
  const allDecided = review.proposals.length > 0 && decided.length === review.proposals.length;
  return (
    <div className="dhc-review" role="group" aria-label={review.title}>
      <div className="dhc-review__head">
        <i className="ri-edit-2-line" aria-hidden />
        <span className="dhc-review__title">{review.title}</span>
        {allDecided ? (
          <span className="dhc-review__done">{decidedSummary(decided)}</span>
        ) : open.length > 0 ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={disabled}
            onClick={() => onAccept(open)}
          >
            Accept all ({open.length})
          </button>
        ) : null}
      </div>
      <ul className="dhc-review__list">
        {review.proposals.map((proposal) => (
          <ProposalRow
            key={proposal.id}
            proposal={proposal}
            state={state[proposal.id]}
            applying={applying?.has(proposal.id) ?? false}
            disabled={disabled}
            onAccept={() => onAccept([proposal.id])}
            onSkip={() => onSkip([proposal.id])}
          />
        ))}
      </ul>
    </div>
  );
}

/* --- Plan ---------------------------------------------------------------- */

/**
 * The stages of a long job as a checklist that fills in while the assistant
 * works: done stages ticked, the current one spinning, the rest waiting.
 */
export function TaskList({ tasks }: { tasks: AgentTask[] }) {
  return (
    <ol className="dhc-tasks" aria-label="Plan">
      {tasks.map((task, index) => (
        <li key={index} className={`is-${task.status}`} aria-current={task.status === "active" ? "step" : undefined}>
          {task.status === "done" ? (
            <i className="ri-check-line" aria-hidden />
          ) : task.status === "active" ? (
            <span className="dh-spinner" aria-hidden />
          ) : (
            <span className="dhc-tasks__dot" aria-hidden />
          )}
          <span className={task.status === "active" ? "dh-shimmer-text" : undefined}>{task.label}</span>
        </li>
      ))}
    </ol>
  );
}
