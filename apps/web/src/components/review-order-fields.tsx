"use client";

import { useEffect, useState } from "react";
import {
  MAX_REVIEWS_PER_DAY_LIMIT,
  NEW_CARD_PLACEMENTS,
  NEW_CARD_PLACEMENT_LABELS,
  NEW_CARD_POSITIONS,
  NEW_CARD_POSITION_LABELS,
  REVIEW_SORT_ORDERS,
  REVIEW_SORT_ORDER_LABELS,
  type NewCardPlacement,
  type NewCardPosition,
  type ReviewOrderSettings,
  type ReviewSortOrder,
} from "@deephaus/shared";
import { SettingsSelect } from "@/components/settings/settings-select";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";

type Props = {
  value: ReviewOrderSettings;
  onChange: (next: ReviewOrderSettings) => void;
  disabled?: boolean;
  idPrefix: string;
  /** "settings" for the Study settings page rows, "panel" for a deck's settings panel. */
  variant: "settings" | "panel";
};

const HELP = {
  siblings:
    "After you study one gap of a cloze or image card, its other gaps wait until tomorrow, so one can't give away another.",
  position: "Cards you're still learning always come first.",
  placement: "Where cards you make from now on go in the deck. Cards already there keep their place.",
  order: "Most likely forgotten first helps most after a break, when there's a backlog.",
  cap: "Cards you're learning don't count. Reviews over the limit wait for another day. Leave empty for no limit.",
};

/** Anki-style review order and limits, shared by Study settings and each deck's panel. */
export function ReviewOrderFields({ value, onChange, disabled = false, idPrefix, variant }: Props) {
  const [capInput, setCapInput] = useState(value.maxReviewsPerDay == null ? "" : String(value.maxReviewsPerDay));
  useEffect(() => {
    setCapInput(value.maxReviewsPerDay == null ? "" : String(value.maxReviewsPerDay));
  }, [value.maxReviewsPerDay]);

  const set = (patch: Partial<ReviewOrderSettings>) => onChange({ ...value, ...patch });
  const commitCap = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "") return set({ maxReviewsPerDay: null });
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) return;
    set({ maxReviewsPerDay: Math.max(0, Math.min(MAX_REVIEWS_PER_DAY_LIMIT, parsed)) });
  };

  const toggle = (
    <button
      type="button"
      role="switch"
      aria-checked={value.spaceOutSiblings}
      aria-label="Space out sibling cards"
      className="dh-toggle"
      disabled={disabled}
      onClick={() => set({ spaceOutSiblings: !value.spaceOutSiblings })}
    />
  );
  const menuSelect = <T extends string>(
    id: string,
    current: T,
    values: readonly T[],
    labels: Record<T, string>,
    onPick: (next: T) => void,
  ) =>
    variant === "settings" ? (
      <SettingsSelect
        id={id}
        size="lg"
        value={current}
        disabled={disabled}
        options={values.map((v) => ({ value: v, label: labels[v] }))}
        onChange={(next) => onPick(next as T)}
      />
    ) : (
      <UntitledMenuSelect
        id={id}
        className="dh-menu-select--block"
        menuWidth="trigger"
        value={current}
        disabled={disabled}
        options={values.map((v) => ({ value: v, label: labels[v] }))}
        onChange={(next) => onPick(next as T)}
      />
    );
  const positionSelect = menuSelect(
    `${idPrefix}-new-position`,
    value.newCardPosition,
    NEW_CARD_POSITIONS,
    NEW_CARD_POSITION_LABELS,
    (newCardPosition: NewCardPosition) => set({ newCardPosition }),
  );
  const placementSelect = menuSelect(
    `${idPrefix}-new-placement`,
    value.newCardPlacement,
    NEW_CARD_PLACEMENTS,
    NEW_CARD_PLACEMENT_LABELS,
    (newCardPlacement: NewCardPlacement) => set({ newCardPlacement }),
  );
  const orderSelect = menuSelect(
    `${idPrefix}-review-order`,
    value.reviewSortOrder,
    REVIEW_SORT_ORDERS,
    REVIEW_SORT_ORDER_LABELS,
    (reviewSortOrder: ReviewSortOrder) => set({ reviewSortOrder }),
  );
  const capField = (
    <input
      id={`${idPrefix}-review-cap`}
      className={variant === "settings" ? "input dhs-select" : "input"}
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      placeholder="No limit"
      aria-label="Maximum reviews per day"
      disabled={disabled}
      value={capInput}
      onChange={(e) => {
        const next = e.target.value;
        if (next !== "" && !/^\d{1,4}$/.test(next)) return;
        setCapInput(next);
        commitCap(next);
      }}
      onBlur={() => commitCap(capInput)}
    />
  );

  if (variant === "panel") {
    return (
      <>
        <div className="dhd-panel-row">
          <div style={{ flex: 1 }}>
            <div className="dhd-strong">Space out sibling cards</div>
            <div className="dhd-help">{HELP.siblings}</div>
          </div>
          {toggle}
        </div>
        <label className="dhd-field" htmlFor={`${idPrefix}-new-position`}>
          <span className="dhd-field__label">New cards</span>
          {positionSelect}
          <span className="dhd-help">{HELP.position}</span>
        </label>
        <label className="dhd-field" htmlFor={`${idPrefix}-new-placement`}>
          <span className="dhd-field__label">Add new cards</span>
          {placementSelect}
          <span className="dhd-help">{HELP.placement}</span>
        </label>
        <label className="dhd-field" htmlFor={`${idPrefix}-review-order`}>
          <span className="dhd-field__label">Review order</span>
          {orderSelect}
        </label>
        <label className="dhd-field" htmlFor={`${idPrefix}-review-cap`}>
          <span className="dhd-field__label">Maximum reviews per day</span>
          {capField}
          <span className="dhd-help">{HELP.cap}</span>
        </label>
      </>
    );
  }

  return (
    <>
      <div className="dhs-row">
        <div className="dhs-row__main">
          <div className="dhs-row__title">Space out sibling cards</div>
          <p className="dhs-muted">{HELP.siblings}</p>
        </div>
        {toggle}
      </div>
      <div className="dhs-row">
        <div className="dhs-row__main">
          <label className="dhs-row__title" htmlFor={`${idPrefix}-new-position`}>
            New cards
          </label>
          <p className="dhs-muted">{HELP.position}</p>
        </div>
        {positionSelect}
      </div>
      <div className="dhs-row">
        <div className="dhs-row__main">
          <label className="dhs-row__title" htmlFor={`${idPrefix}-new-placement`}>
            Add new cards
          </label>
          <p className="dhs-muted">{HELP.placement}</p>
        </div>
        {placementSelect}
      </div>
      <div className="dhs-row">
        <div className="dhs-row__main">
          <label className="dhs-row__title" htmlFor={`${idPrefix}-review-order`}>
            Review order
          </label>
          <p className="dhs-muted">{HELP.order}</p>
        </div>
        {orderSelect}
      </div>
      <div className="dhs-row dhs-row--flush">
        <div className="dhs-row__main">
          <label className="dhs-row__title" htmlFor={`${idPrefix}-review-cap`}>
            Maximum reviews per day
          </label>
          <p className="dhs-muted">{HELP.cap}</p>
        </div>
        {capField}
      </div>
    </>
  );
}
