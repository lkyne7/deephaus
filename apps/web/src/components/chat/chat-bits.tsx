"use client";

import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { WebSource } from "@deephaus/shared";
import "./chat.css";

/**
 * Small pieces shared by the app's chats (Create and Explain), so both read
 * like Claude: sans-serif replies with no bubble, a Copy action under each,
 * a "Thinking" line while one is written, and a jump back to the newest.
 */

/** The clipboard API, falling back to a hidden text box where it's refused. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement("textarea");
    box.value = text;
    box.setAttribute("readonly", "");
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.append(box);
    box.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      box.remove();
    }
  }
}

/** Copies a reply, then shows a check for a moment. */
export function ChatCopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  return (
    <button
      type="button"
      className="dh-chat-action"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timer.current) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setCopied(false), 1600);
        });
      }}
    >
      <i className={copied ? "ri-check-line" : "ri-file-copy-line"} aria-hidden />
    </button>
  );
}

/**
 * Thumbs up and down on a reply, like Claude's. The pressed one fills in;
 * pressing it again takes the rating back.
 */
export function ChatFeedbackButtons({
  rating,
  onRate,
}: {
  rating?: "up" | "down" | null;
  onRate: (rating: "up" | "down") => void;
}) {
  return (
    <>
      <button
        type="button"
        className="dh-chat-action"
        aria-label="Good response"
        aria-pressed={rating === "up"}
        title={rating === "up" ? "You rated this good" : "Good response"}
        data-active={rating === "up" ? "" : undefined}
        onClick={() => onRate("up")}
      >
        <i className={rating === "up" ? "ri-thumb-up-fill" : "ri-thumb-up-line"} aria-hidden />
      </button>
      <button
        type="button"
        className="dh-chat-action"
        aria-label="Bad response"
        aria-pressed={rating === "down"}
        title={rating === "down" ? "You rated this bad" : "Bad response"}
        data-active={rating === "down" ? "" : undefined}
        onClick={() => onRate("down")}
      >
        <i className={rating === "down" ? "ri-thumb-down-fill" : "ri-thumb-down-line"} aria-hidden />
      </button>
    </>
  );
}

/** The row of actions under a reply. `latest` keeps it visible; older ones show on hover. */
export function ChatActions({ latest, children }: { latest?: boolean; children: ReactNode }) {
  return (
    <div className="dh-chat-actions" data-latest={latest ? "" : undefined}>
      {children}
    </div>
  );
}

/** Shown in place of a reply while it is being written. */
export function ChatThinking({ label = "Thinking…" }: { label?: string }) {
  return (
    <div className="dh-chat-thinking" role="status">
      <i className="ri-sparkling-2-fill dh-chat-thinking__mark" aria-hidden />
      <span className="dh-shimmer-text">{label}</span>
    </div>
  );
}

/**
 * A round "jump to the newest" button. Put it last inside the scrolling column:
 * it sticks to the bottom edge of the view and takes no space.
 */
export function ChatJumpButton({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  return (
    <div className="dh-chat-jump" data-visible={visible ? "" : undefined} aria-hidden={!visible}>
      <button
        type="button"
        className="dh-chat-jump__button"
        aria-label="Scroll to the newest message"
        tabIndex={visible ? 0 : -1}
        onClick={onClick}
      >
        <i className="ri-arrow-down-line" aria-hidden />
      </button>
    </div>
  );
}

/** The site's name as people know it: the host without "www.". */
function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** The site's own icon, or its first letter where it has none. */
function SourceIcon({ url }: { url: string }) {
  const host = sourceHost(url);
  const [failed, setFailed] = useState(false);
  if (failed || !host) {
    return (
      <span className="dh-chat-source-icon dh-chat-source-icon--letter" aria-hidden>
        {(host[0] ?? "?").toUpperCase()}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- tiny third-party favicons, not worth next/image
    <img
      className="dh-chat-source-icon"
      src={`https://${host}/favicon.ico`}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

/**
 * The web pages a reply searched and cited, like Claude: a small "N sources"
 * pill with the sites' icons that opens a list of links.
 */
export function ChatSources({ sources }: { sources?: WebSource[] | null }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const links = (sources ?? []).filter((source) => isWebLink(source.url));
  if (links.length === 0) return null;
  return (
    <div className="dh-chat-sources">
      <button
        type="button"
        className="dh-chat-sources__toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="dh-chat-sources__icons" aria-hidden>
          {links.slice(0, 3).map((source) => (
            <SourceIcon key={source.url} url={source.url} />
          ))}
        </span>
        <span>
          {links.length} {links.length === 1 ? "source" : "sources"}
        </span>
        <i className={open ? "ri-arrow-up-s-line" : "ri-arrow-down-s-line"} aria-hidden />
      </button>
      {open ? (
        <ol id={listId} className="dh-chat-sources__list">
          {links.map((source) => (
            <li key={source.url}>
              <a href={source.url} target="_blank" rel="noopener noreferrer nofollow" className="dh-chat-sources__link">
                <SourceIcon url={source.url} />
                <span className="dh-chat-sources__title">{source.title}</span>
                <span className="dh-chat-sources__host">{sourceHost(source.url)}</span>
              </a>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;

/**
 * Links a reply wrote inline, which its sources list already shows:
 * `[label](https://…)` keeps its label, and a bare `(https://…)` goes.
 */
function stripInlineLinks(text: string): string {
  return text
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1")
    .replace(/[ \t]*\((https?:\/\/[^)\s]+)\)/g, "");
}

/** `**bold**` inside a line; everything else stays plain text. */
function inline(text: string): ReactNode {
  const parts = stripInlineLinks(text).split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, index) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={index}>{part.slice(2, -2)}</strong>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

/**
 * A plain-text reply laid out as paragraphs and simple lists, the way Claude
 * shows short prose. Blank lines split paragraphs; `- ` or `1. ` lines become a list.
 */
export function ChatText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n\s*\n/);
  return (
    <div className="dh-chat-text">
      {blocks.map((block, index) => {
        const lines = block.split("\n").filter((line) => line.trim());
        if (lines.length > 0 && lines.every((line) => LIST_ITEM.test(line))) {
          const ordered = /^\s*\d/.test(lines[0]!);
          const items = lines.map((line, i) => <li key={i}>{inline(line.replace(LIST_ITEM, ""))}</li>);
          return ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>;
        }
        return (
          <p key={index}>
            {lines.map((line, i) => (
              <Fragment key={i}>
                {i > 0 ? <br /> : null}
                {inline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
