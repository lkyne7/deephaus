"use client";

import { DEFAULT_DESIRED_RETENTION } from "@deephaus/shared";

const RECOMMENDED_RETENTION_PCT = Math.round(DEFAULT_DESIRED_RETENTION * 100);

export type FsrsSettingsValues = {
  desiredRetention: number;
  newCardsPerDay: number;
};

type Props = {
  values: FsrsSettingsValues;
  onChange: (patch: Partial<FsrsSettingsValues>) => void;
  disabled?: boolean;
  /** When set, fields are read-only and show inherited global values. */
  inheritedFromGlobal?: boolean;
  idPrefix?: string;
  /** Drops the hints under each field, for pages that explain them elsewhere. */
  compact?: boolean;
};

export function FsrsSettingsFields({
  values,
  onChange,
  disabled = false,
  inheritedFromGlobal = false,
  idPrefix = "fsrs",
  compact = false,
}: Props) {
  const readOnly = disabled || inheritedFromGlobal;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: compact ? 16 : 24 }}>
      <div>
        <label
          htmlFor={`${idPrefix}-retention`}
          style={{
            display: "flex",
            justifyContent: "space-between",
            font: "500 13px/20px var(--font-sans)",
            color: "var(--ink-700)",
            marginBottom: 6,
          }}
        >
          <span>Desired retention</span>
          <strong style={{ color: "var(--ink-900)", fontWeight: compact ? 500 : undefined }}>
            {Math.round(values.desiredRetention * 100)}%
            {Math.round(values.desiredRetention * 100) === RECOMMENDED_RETENTION_PCT ? (
              <span style={{ color: "var(--fg-4)", fontWeight: 400 }}> · Recommended</span>
            ) : null}
          </strong>
        </label>
        <input
          id={`${idPrefix}-retention`}
          type="range"
          min={70}
          max={97}
          step={1}
          value={Math.round(values.desiredRetention * 100)}
          onChange={(e) =>
            onChange({ desiredRetention: Number(e.target.value) / 100 })
          }
          disabled={readOnly}
          className="dh-range"
          style={{
            width: "100%",
            accentColor: "var(--teal-500)",
            "--dh-range-fill": `${((Math.round(values.desiredRetention * 100) - 70) / 27) * 100}%`,
          } as React.CSSProperties}
        />
        {!compact && <p
          style={{
            font: "400 12px/18px var(--font-sans)",
            color: "var(--fg-4)",
            marginTop: 6,
            // Keep a constant block height so toggling global defaults doesn't
            // resize the surrounding settings card.
            minHeight: 36,
          }}
        >
          {inheritedFromGlobal
            ? "Using your global profile default. Turn off “Use global defaults” on this deck to customize."
            : `${RECOMMENDED_RETENTION_PCT}% is recommended. Higher retention schedules more frequent reviews.`}
        </p>}
      </div>
      <div>
        <label
          htmlFor={`${idPrefix}-new-cards`}
          style={{
            display: "flex",
            justifyContent: "space-between",
            font: "500 13px/20px var(--font-sans)",
            color: "var(--ink-700)",
            marginBottom: 6,
          }}
        >
          <span>New cards per day</span>
          {!compact && <strong style={{ color: "var(--ink-900)" }}>{values.newCardsPerDay}</strong>}
        </label>
        <input
          id={`${idPrefix}-new-cards`}
          type="number"
          min={0}
          max={200}
          step={1}
          value={values.newCardsPerDay}
          onChange={(e) =>
            onChange({
              newCardsPerDay: Math.max(0, Math.min(200, Number(e.target.value) || 0)),
            })
          }
          disabled={readOnly}
          className="input"
          style={{ width: "100%" }}
        />
        {!compact && <p
          style={{
            font: "400 12px/18px var(--font-sans)",
            color: "var(--fg-4)",
            marginTop: 6,
            minHeight: 36,
          }}
        >
          {inheritedFromGlobal
            ? "Using your global profile default for how many unseen cards are introduced each day."
            : "How many never-seen cards Dekki introduces from this deck each day."}
        </p>}
      </div>
    </div>
  );
}
