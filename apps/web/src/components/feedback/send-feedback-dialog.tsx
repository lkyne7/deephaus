"use client";

import {
  FEEDBACK_IMAGE_TYPES,
  FEEDBACK_KINDS,
  MAX_FEEDBACK_CHARS,
  MAX_FEEDBACK_SCREENSHOTS,
  type FeedbackKind,
} from "@deephaus/shared";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ClipboardEvent } from "react";
import { mutate } from "swr";
import { AnimatedModal } from "@/components/motion/animated-modal";
import { feedbackKeys, SCREENSHOT_MAX_BYTES, sendFeedback } from "@/lib/feedback/client";
import { prepareImageForUpload } from "@/lib/sources/prepare-image";
import "./feedback.css";

type Shot = { key: string; file: File; url: string };

type Props = {
  open: boolean;
  onClose: () => void;
  /** What it opens on when nothing has been written yet. */
  initialKind?: FeedbackKind;
};

/**
 * Report a bug, request a feature or share feedback, from wherever the person
 * is. Keep it mounted while closed: what they wrote is still there when they
 * open it again.
 */
export function SendFeedbackDialog({ open, onClose, initialKind = "bug" }: Props) {
  const pathname = usePathname();
  const fileRef = useRef<HTMLInputElement>(null);
  // One id per report, kept across retries so it is never filed twice. A changed
  // report gets a new one: the server drops a second send under an id it has.
  const idRef = useRef<string | null>(null);
  const [kind, setKind] = useState<FeedbackKind>(initialKind);
  const [message, setMessage] = useState("");
  const [shots, setShots] = useState<Shot[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const shotsRef = useRef<Shot[]>([]);
  shotsRef.current = shots;
  useEffect(() => () => shotsRef.current.forEach((shot) => URL.revokeObjectURL(shot.url)), []);

  useEffect(() => {
    if (open && !message && shotsRef.current.length === 0) setKind(initialKind);
    // Only as it opens: typing must not switch the kind back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKind]);

  useEffect(() => {
    idRef.current = null;
  }, [kind, message, shots]);

  const close = useCallback(() => {
    if (sending) return;
    setSent(false);
    setError(null);
    onClose();
  }, [sending, onClose]);

  const option = FEEDBACK_KINDS.find((entry) => entry.value === kind)!;
  const room = MAX_FEEDBACK_SCREENSHOTS - shots.length;

  async function addFiles(files: File[]) {
    if (files.length === 0 || preparing) return;
    setError(null);
    const images = files.filter((file) => (FEEDBACK_IMAGE_TYPES as readonly string[]).includes(file.type));
    if (images.length < files.length) setError("Screenshots must be PNG, JPEG or WebP.");
    else if (images.length > room) setError(`You can attach up to ${MAX_FEEDBACK_SCREENSHOTS} screenshots.`);
    setPreparing(true);
    try {
      for (const image of images.slice(0, room)) {
        const file = await prepareImageForUpload(image, SCREENSHOT_MAX_BYTES);
        setShots((current) => [...current, { key: crypto.randomUUID(), file, url: URL.createObjectURL(file) }]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open that picture.");
    } finally {
      setPreparing(false);
    }
  }

  function removeShot(shot: Shot) {
    URL.revokeObjectURL(shot.url);
    setShots((current) => current.filter((entry) => entry.key !== shot.key));
  }

  function onPaste(event: ClipboardEvent) {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  }

  async function submit() {
    if (sending || preparing || !message.trim()) return;
    setSending(true);
    setError(null);
    idRef.current ??= crypto.randomUUID();
    try {
      await sendFeedback({
        id: idRef.current,
        kind,
        message: message.trim(),
        pathname,
        screenshots: shots.map((shot) => shot.file),
      });
      idRef.current = null;
      shots.forEach((shot) => URL.revokeObjectURL(shot.url));
      setShots([]);
      setMessage("");
      setSent(true);
      void mutate(feedbackKeys.mine);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send your feedback. Please try again.");
    } finally {
      setSending(false);
    }
  }

  if (!open) return null;

  if (sent) {
    return (
      <AnimatedModal title="Thanks for telling us" onClose={close} maxWidth={500} closeOnEscape>
        <div className="dh-fb-form">
          <p className="dh-fb-text" role="status">
            The Dekki team reads everything people send. If we reply or its status changes, you&apos;ll see it in your
            inbox.
          </p>
          <div className="dh-fb-actions">
            <Link className="btn btn-ghost" href="/feedback?tab=yours" onClick={close}>
              See your feedback
            </Link>
            <button type="button" className="btn btn-primary" onClick={close} autoFocus>
              Done
            </button>
          </div>
        </div>
      </AnimatedModal>
    );
  }

  return (
    <AnimatedModal title="Send feedback" onClose={close} maxWidth={500} closeOnEscape>
      <form
        className="dh-fb-form"
        onPaste={onPaste}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void addFiles([...event.dataTransfer.files]);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="dh-fb-kinds" role="group" aria-label="What is this about?">
          {FEEDBACK_KINDS.map((entry) => (
            <button
              key={entry.value}
              type="button"
              className="dh-filter"
              aria-pressed={kind === entry.value}
              onClick={() => setKind(entry.value)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <textarea
          className="textarea dh-fb-message"
          value={message}
          maxLength={MAX_FEEDBACK_CHARS}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={option.prompt}
          aria-label={option.prompt}
          disabled={sending}
          autoFocus
        />
        {kind === "feature" ? (
          <p className="dh-fb-hint">
            Someone may have asked already.{" "}
            <Link href="/feedback" onClick={close}>
              Vote on ideas
            </Link>
          </p>
        ) : null}

        <div className="dh-fb-shots">
          {shots.map((shot, i) => (
            <div key={shot.key} className="dh-fb-shot">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={shot.url} alt={`Screenshot ${i + 1}`} />
              <button
                type="button"
                aria-label={`Remove screenshot ${i + 1}`}
                disabled={sending}
                onClick={() => removeShot(shot)}
              >
                <i className="ri-close-line" aria-hidden />
              </button>
            </div>
          ))}
          {room > 0 ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={sending || preparing}
              onClick={() => fileRef.current?.click()}
            >
              <i className="ri-image-add-line" aria-hidden />
              {preparing ? "Adding…" : "Add screenshots"}
            </button>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            accept={FEEDBACK_IMAGE_TYPES.join(",")}
            multiple
            hidden
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              // Cleared so the same file can be chosen again after it is removed.
              event.target.value = "";
              void addFiles(files);
            }}
          />
        </div>

        {error ? (
          <p className="dh-fb-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="dh-fb-actions">
          <p className="dh-fb-hint">
            We also receive your account email, the page you&apos;re on, your app version and your browser. We may
            email you about this.
          </p>
          <button type="submit" className="btn btn-primary" disabled={sending || preparing || !message.trim()}>
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
}
