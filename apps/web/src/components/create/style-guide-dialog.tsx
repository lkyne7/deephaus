"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_STYLE_GUIDE_CHARS } from "@deephaus/shared";
import { AnimatedModal } from "@/components/motion/animated-modal";

type Props = {
  open: boolean;
  deckName: string;
  value: string;
  onClose: () => void;
  /** Saves the new guide; rejects with a message to show. */
  onSave: (next: string) => Promise<void>;
};

/**
 * The deck's style guide: lasting instructions every card in it follows, like
 * Claude's project instructions. The chat assistant also saves to it when the
 * person says "always…" or "from now on…".
 */
export function StyleGuideDialog({ open, deckName, value, onClose, onSave }: Props) {
  const [text, setText] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setText(value);
    setError(null);
    const id = window.requestAnimationFrame(() => textRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open, value]);

  if (!open) return null;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await onSave(text.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the style guide.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AnimatedModal
      title="Style guide"
      subtitle={`How every card in ${deckName || "this deck"} should be written. New cards, rewrites and generation runs all follow it.`}
      onClose={onClose}
      maxWidth={560}
      closeOnEscape
    >
      <form
        style={s.body}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="field">
          <textarea
            ref={textRef}
            className="textarea"
            value={text}
            maxLength={MAX_STYLE_GUIDE_CHARS}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void save();
              }
            }}
            placeholder={"Prefer fill-in-the-blank cards\nKeep answers under 10 words\nBritish spelling\nI'm studying for USMLE Step 1"}
            aria-label="Style guide"
            style={s.textArea}
          />
          <span style={s.hint}>
            One preference per line. You can also tell the assistant, e.g. “from now on, always add an example”.
          </span>
        </div>
        {error ? (
          <div className="notice notice-error dhc-notice" role="alert">
            <i className="ri-error-warning-line" aria-hidden />
            <span>{error}</span>
          </div>
        ) : null}
        <div style={s.actions}>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || text.trim() === value.trim()}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
}

const s: Record<string, React.CSSProperties> = {
  body: { display: "flex", flexDirection: "column", gap: 16 },
  textArea: { minHeight: 160, resize: "vertical" },
  hint: { font: "400 12px/18px var(--font-sans)", color: "var(--fg-quaternary)" },
  actions: { display: "flex", justifyContent: "flex-end", gap: 8 },
};
