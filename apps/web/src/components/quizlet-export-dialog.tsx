"use client";

import { useEffect, useRef, useState } from "react";
import type { QuizletExportResponse } from "@deephaus/api-client";
import { QUIZLET_EXPORT_NOTE, quizletLeftOutSummary, quizletReadyLabel } from "@deephaus/shared";
import { AnimatedModal } from "@/components/motion/animated-modal";
import { QuizletLogo } from "@/components/brand-logos";

type Props = {
  open: boolean;
  projectId: string;
  deckName: string;
  onClose: () => void;
};

const QUIZLET_CREATE_URL = "https://quizlet.com/create-set";

/**
 * Deck → Quizlet. Quizlet's "Import" box takes pasted text, so the main
 * action copies the cards; a .txt download is there for big decks or for
 * importing later on another computer.
 */
export function QuizletExportDialog({ open, projectId, deckName, onClose }: Props) {
  const [result, setResult] = useState<QuizletExportResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    setCopied(false);
    const controller = new AbortController();
    let timedOut = false;
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 120_000);
    void (async () => {
      try {
        const res = await fetch(`/api/export/quizlet?project_id=${encodeURIComponent(projectId)}`, {
          credentials: "include",
          signal: controller.signal,
        });
        const body = (await res.json().catch(() => null)) as
          | (QuizletExportResponse & { error?: string })
          | null;
        if (!res.ok || !body || typeof body.text !== "string") {
          throw new Error(body?.error ?? "Could not get the cards ready.");
        }
        if (!cancelled) setResult(body);
      } catch (err) {
        if (cancelled) return;
        setError(
          timedOut
            ? "Getting the cards ready took too long. Try again."
            : err instanceof Error
              ? err.message
              : "Could not get the cards ready.",
        );
      } finally {
        window.clearTimeout(timeout);
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [open, projectId]);

  useEffect(
    () => () => {
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    },
    [],
  );

  async function copy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.text);
      setCopied(true);
      if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setError("Couldn't copy. Download the .txt file and paste from it instead.");
    }
  }

  function download() {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([result.text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = result.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  if (!open) return null;

  const leftOut = result ? quizletLeftOutSummary(result) : null;

  return (
    <AnimatedModal title="Export for Quizlet" onClose={onClose} maxWidth={480}>
      <div style={s.body}>
        <div style={s.summary}>
          <QuizletLogo size={28} />
          <div style={s.summaryText}>
            <div style={s.deck}>{deckName}</div>
            <div style={s.muted} role="status" aria-live="polite">
              {result ? (
                quizletReadyLabel(result)
              ) : error ? null : (
                <>
                  <i className="ri-loader-4-line icon-spin" aria-hidden /> Getting your cards ready…
                </>
              )}
            </div>
          </div>
        </div>

        {leftOut ? <p style={s.muted}>{leftOut}</p> : null}

        <ol style={s.steps}>
          <li>Copy the cards.</li>
          <li>
            In Quizlet,{" "}
            <a href={QUIZLET_CREATE_URL} target="_blank" rel="noreferrer noopener">
              create a set
            </a>{" "}
            and choose <strong>Import</strong>.
          </li>
          <li>
            Paste, and keep <strong>Tab</strong> and <strong>New line</strong> as the separators.
          </li>
        </ol>

        <p style={s.note}>{QUIZLET_EXPORT_NOTE}</p>

        {error ? (
          <div style={s.error} role="alert">
            {error}
          </div>
        ) : null}

        <div style={s.footer}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={download}
            disabled={!result || result.rows === 0}
          >
            <i className="ri-download-2-line" aria-hidden />
            Download .txt
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void copy()}
            disabled={!result || result.rows === 0}
          >
            <i className={copied ? "ri-check-line" : "ri-file-copy-line"} aria-hidden />
            {copied ? "Copied" : "Copy cards"}
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}

const s: Record<string, React.CSSProperties> = {
  body: { display: "flex", flexDirection: "column", gap: 14 },
  summary: { display: "flex", alignItems: "center", gap: 12 },
  summaryText: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 },
  deck: {
    font: "500 15px/20px var(--font-sans)",
    color: "var(--text-primary)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  muted: { margin: 0, font: "400 13px/18px var(--font-sans)", color: "var(--text-secondary)" },
  steps: {
    margin: 0,
    paddingLeft: 20,
    display: "flex",
    flexDirection: "column",
    gap: 4,
    font: "400 14px/20px var(--font-sans)",
    color: "var(--text-primary)",
  },
  note: { margin: 0, font: "400 12px/17px var(--font-sans)", color: "var(--text-tertiary)" },
  error: { font: "400 13px/18px var(--font-sans)", color: "var(--danger)" },
  footer: { display: "flex", justifyContent: "flex-end", gap: 8 },
};
