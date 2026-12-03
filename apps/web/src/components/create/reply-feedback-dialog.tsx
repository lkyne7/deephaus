"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatedModal } from "@/components/motion/animated-modal";
import {
  MAX_FEEDBACK_COMMENT_CHARS,
  REPLY_FEEDBACK_REASONS,
  type ReplyFeedbackReason,
} from "@/lib/create-agent/feedback";

type Props = {
  open: boolean;
  /** The reasons and comment already given, when reopened. */
  initialReasons?: string[];
  initialComment?: string;
  /** Adaptive generation is off, so the rating won't shape later cards. */
  learningOff?: boolean;
  onClose: () => void;
  onSubmit: (input: { reasons: ReplyFeedbackReason[]; comment: string }) => Promise<void>;
};

/**
 * After a thumbs down, like Claude: what went wrong, all optional. The rating
 * is already saved; this adds why, which is what later cards learn from most.
 */
export function ReplyFeedbackDialog({ open, initialReasons, initialComment, learningOff, onClose, onSubmit }: Props) {
  const [reasons, setReasons] = useState<Set<ReplyFeedbackReason>>(new Set());
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setReasons(new Set((initialReasons ?? []) as ReplyFeedbackReason[]));
    setComment(initialComment ?? "");
    setError(null);
  }, [open, initialReasons, initialComment]);

  if (!open) return null;

  function toggle(value: ReplyFeedbackReason) {
    setReasons((current) => {
      const next = new Set(current);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        reasons: REPLY_FEEDBACK_REASONS.map((reason) => reason.value).filter((value) => reasons.has(value)),
        comment: comment.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send your feedback.");
    } finally {
      setSaving(false);
    }
  }

  const empty = reasons.size === 0 && !comment.trim();

  return (
    <AnimatedModal
      title="What went wrong?"
      subtitle={
        learningOff
          ? "Adaptive generation is off in Settings, so this won't change future cards."
          : "Optional. Future cards for you learn from this."
      }
      onClose={onClose}
      maxWidth={500}
      closeOnEscape
    >
      <form
        style={s.body}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="dhc-feedback__reasons" role="group" aria-label="What went wrong">
          {REPLY_FEEDBACK_REASONS.map((reason) => (
            <button
              key={reason.value}
              type="button"
              className="dhc-feedback__reason"
              aria-pressed={reasons.has(reason.value)}
              onClick={() => toggle(reason.value)}
            >
              {reasons.has(reason.value) ? <i className="ri-check-line" aria-hidden /> : null}
              {reason.label}
            </button>
          ))}
        </div>
        <div className="field">
          <textarea
            ref={textRef}
            className="textarea"
            value={comment}
            maxLength={MAX_FEEDBACK_COMMENT_CHARS}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="What should the cards have been like? e.g. shorter answers, one fact per card"
            aria-label="Tell us more"
            style={s.textArea}
          />
        </div>
        {error ? (
          <div className="notice notice-error dhc-notice" role="alert">
            <i className="ri-error-warning-line" aria-hidden />
            <span>{error}</span>
          </div>
        ) : null}
        <div style={s.actions}>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            {empty ? "Skip" : "Cancel"}
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || empty}>
            {saving ? "Sending…" : "Send"}
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
}

const s: Record<string, React.CSSProperties> = {
  body: { display: "flex", flexDirection: "column", gap: 16 },
  textArea: { minHeight: 96, resize: "vertical" },
  actions: { display: "flex", justifyContent: "flex-end", gap: 8 },
};
