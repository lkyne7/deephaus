"use client";

/**
 * The cloze editor's "Reveal one by one" switch (AnKing's "One by one" field):
 * in study, blanks that share a number come back one at a time instead of
 * all at once. Suited to lists, where each item is its own blank.
 */
export function CardOneByOneToggle({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="dh-card-one-by-one">
      <div className="dh-card-one-by-one__text">
        <span className="dh-card-one-by-one__label" id="dh-card-one-by-one-label">
          Reveal one by one
        </span>
        <span className="dh-card-one-by-one__hint">
          Blanks that share a number are shown in turn, top to bottom.
        </span>
      </div>
      <button
        type="button"
        role="switch"
        className="dh-toggle"
        aria-checked={checked}
        aria-labelledby="dh-card-one-by-one-label"
        disabled={disabled}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}
