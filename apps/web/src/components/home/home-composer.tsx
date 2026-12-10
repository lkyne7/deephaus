"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import { CardSettingsMenu, cardSettingsSummary } from "@/components/create/card-settings-menu";
import { ComposerSourceDialog, type ComposerSourceDialogMode } from "@/components/create/composer-source-dialog";
import {
  attachmentDetail,
  attachmentIcon,
  attachmentTitle,
  attachmentsFromFiles,
  attachmentsFromPaste,
  type ComposerAttachment,
} from "@/components/create/composer-sources";
import { markAutoSend } from "@/lib/create/auto-send";
import { handOffToCreate, type CreateHandoff } from "@/lib/create/handoff";
import { useGenerationChoice } from "@/lib/create/use-generation-choice";
import { useOnline } from "@/lib/offline/use-online";
import { DOCUMENT_ACCEPT, IMAGE_ACCEPT, MEDIA_ACCEPT } from "@/lib/sources/file-types";
import { appendTranscript, useVoicePrompt } from "@/lib/voice/use-voice-prompt";
import { VoicePromptButton } from "@/components/voice-prompt-button";

/** Longer messages are handed over in memory: a URL this size may be refused, once encoded. */
const MAX_PROMPT_URL_LENGTH = 6000;

const FILE_ACCEPT = `${DOCUMENT_ACCEPT},${IMAGE_ACCEPT},${MEDIA_ACCEPT}`;

const LINKED_SOURCES: Array<{ mode: ComposerSourceDialogMode; icon: string; label: string }> = [
  { mode: "website", icon: "ri-global-line", label: "Website link" },
  { mode: "youtube", icon: "ri-youtube-line", label: "YouTube link" },
  { mode: "notion", icon: "ri-notion-line", label: "Notion page" },
  { mode: "drive", icon: "ri-drive-line", label: "Google Drive file" },
];

type Menu = "add" | "settings" | "deck" | null;

export type HomeComposerHandle = {
  /** Opens the file picker. */
  pickFiles: () => void;
  /** Opens the dialog for a source that isn't a file. */
  addSource: (mode: ComposerSourceDialogMode) => void;
  /** Sends something ready-made, as if it had been typed here. */
  send: (message: CreateHandoff) => void;
};

type Props = {
  placeholder: string;
  /** `start` is the larger first-run composer. */
  variant?: "flat" | "start";
  decks?: Array<{ id: string; name: string }>;
  /** Called as a typed message or its sources leave for Create. */
  onSend?: (message: { text: string; attachments: ComposerAttachment[] }) => void;
};

/**
 * Takes what Create's composer takes (a message, files, links, long notes)
 * and sends it to Create, which takes the conversation from there.
 */
export const HomeComposer = forwardRef<HomeComposerHandle, Props>(function HomeComposer(
  { placeholder, variant = "flat", decks = [], onSend },
  ref,
) {
  const router = useRouter();
  const online = useOnline();
  const [text, setText] = useState("");
  const [menu, setMenu] = useState<Menu>(null);
  const [deckId, setDeckId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<ComposerSourceDialogMode | null>(null);
  const [dragging, setDragging] = useState(false);
  const { controls, flush } = useGenerationChoice(deckId);
  const settingsSummary = cardSettingsSummary(controls);
  const voice = useVoicePrompt((transcript) => {
    setText((current) => appendTranscript(current, transcript));
    inputRef.current?.focus();
  });

  const prompt = text.trim();
  const canSend = (prompt.length > 0 || attachments.length > 0) && online;

  async function open(message: CreateHandoff) {
    // Create reads the deck's settings when it opens, so let a pending save land first.
    await flush();
    const params = new URLSearchParams();
    if (deckId) params.set("deck", deckId);
    params.set("prompt", message.text);
    if (message.attachments.length === 0 && params.toString().length <= MAX_PROMPT_URL_LENGTH) {
      markAutoSend(message.text);
      router.push(`/create?${params}`);
      return;
    }
    handOffToCreate(message);
    router.push(deckId ? `/create?deck=${deckId}` : "/create?new=1");
  }

  function send() {
    if (!canSend) return;
    onSend?.({ text: prompt, attachments });
    void open({ text: prompt, attachments });
  }

  function attach(result: { attachments: ComposerAttachment[]; error: string | null }) {
    setAttachError(result.error);
    if (result.attachments.length > 0) setAttachments((current) => [...current, ...result.attachments]);
    inputRef.current?.focus();
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = attachmentsFromPaste(event.clipboardData);
    if (!pasted) return;
    event.preventDefault();
    attach(pasted);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    setDragging(false);
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    attach(attachmentsFromFiles(Array.from(event.dataTransfer.files)));
  }

  const openRef = useRef(open);
  openRef.current = open;
  useImperativeHandle(
    ref,
    () => ({
      pickFiles: () => fileRef.current?.click(),
      addSource: setDialog,
      send: (message) => void openRef.current(message),
    }),
    [],
  );

  // Grow the textarea with its content up to the CSS max-height.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  useEffect(() => {
    if (!menu) return;
    function onDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setMenu(null);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setMenu(null);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const deckLabel = decks.find((deck) => deck.id === deckId)?.name ?? "New deck";

  return (
    <div
      ref={rootRef}
      className={`dh-home-composer dh-home-composer--${variant}${dragging ? " is-dragging" : ""}`}
      data-tour="home-composer"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <input
        ref={fileRef}
        type="file"
        accept={FILE_ACCEPT}
        multiple
        hidden
        tabIndex={-1}
        aria-label="Upload files"
        onChange={(event) => {
          attach(attachmentsFromFiles(Array.from(event.target.files ?? [])));
          event.target.value = "";
        }}
      />
      {attachments.length > 0 ? (
        <div className="dhc-atts">
          {attachments.map((attachment) => (
            <div key={attachment.id} className="dhc-att">
              <span className="dhc-att__icon">
                <i className={attachmentIcon(attachment)} aria-hidden />
              </span>
              <span className="dhc-att__text">
                <span className="dhc-att__title" title={attachmentTitle(attachment)}>
                  {attachmentTitle(attachment)}
                </span>
                <span className="dhc-att__detail">{attachmentDetail(attachment)}</span>
              </span>
              <button
                type="button"
                className="dhc-att__remove"
                aria-label={`Remove ${attachmentTitle(attachment)}`}
                onClick={() => setAttachments((current) => current.filter((item) => item.id !== attachment.id))}
              >
                <i className="ri-close-line" aria-hidden />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <textarea
        ref={inputRef}
        className="dh-home-composer__input"
        rows={1}
        value={text}
        placeholder={attachments.length > 0 ? "Add instructions, or just send…" : placeholder}
        aria-label="Make new cards"
        onChange={(event) => {
          voice.clearError();
          setAttachError(null);
          setText(event.target.value);
        }}
        onPaste={onPaste}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
      />
      {attachError ? (
        <p className="dh-home-composer__hint" role="alert">
          {attachError}
        </p>
      ) : !online ? (
        <p className="dh-home-composer__hint">Making cards needs a connection.</p>
      ) : voice.error ? (
        <p className="dh-home-composer__hint" role="alert">
          {voice.error}
        </p>
      ) : null}
      <div className="dh-home-composer__row">
        <div className="dh-home-composer__anchor">
          <button
            type="button"
            className="dh-home-composer__add"
            aria-label="Add a source or import"
            aria-haspopup="menu"
            aria-expanded={menu === "add"}
            onClick={() => setMenu(menu === "add" ? null : "add")}
          >
            <i className="ri-add-line" aria-hidden />
          </button>
          {menu === "add" ? (
            <div className="dh-home-composer__menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="dh-menu-row"
                onClick={() => {
                  setMenu(null);
                  fileRef.current?.click();
                }}
              >
                <i className="ri-attachment-2" aria-hidden />
                Upload files or photos
              </button>
              {LINKED_SOURCES.map((source) => (
                <button
                  key={source.mode}
                  type="button"
                  role="menuitem"
                  className="dh-menu-row"
                  onClick={() => {
                    setMenu(null);
                    setDialog(source.mode);
                  }}
                >
                  <i className={source.icon} aria-hidden />
                  {source.label}
                </button>
              ))}
              <div className="dh-menu-sep" />
              <Link href="/create?import=anki" role="menuitem" className="dh-menu-row">
                <i className="ri-folder-download-line" aria-hidden />
                Import from Anki
              </Link>
              <Link href="/create?import=quizlet" role="menuitem" className="dh-menu-row">
                <i className="ri-file-copy-2-line" aria-hidden />
                Import from Quizlet
              </Link>
            </div>
          ) : null}
        </div>
        <div className="dhc-menu-root dhc-menu-root--shrink">
          <button
            type="button"
            className="dh-home-tool dh-home-composer__settings"
            aria-haspopup="menu"
            aria-expanded={menu === "settings"}
            aria-label={settingsSummary.ariaLabel}
            title={settingsSummary.title}
            onClick={() => setMenu(menu === "settings" ? null : "settings")}
          >
            <i className="ri-equalizer-line" aria-hidden />
            <span className="dh-home-composer__deck-label">{settingsSummary.label}</span>
            <i className="ri-arrow-down-s-line" aria-hidden />
          </button>
          {menu === "settings" ? <CardSettingsMenu controls={controls} placement="down" /> : null}
        </div>
        <span className="dh-spacer" />
        {decks.length > 0 ? (
          <div className="dh-home-composer__anchor">
            <button
              type="button"
              className="dh-home-tool"
              aria-haspopup="menu"
              aria-expanded={menu === "deck"}
              onClick={() => setMenu(menu === "deck" ? null : "deck")}
            >
              <i className="ri-folder-3-line" aria-hidden />
              <span className="dh-home-composer__deck-label">{deckLabel}</span>
              <i className="ri-arrow-down-s-line" aria-hidden />
            </button>
            {menu === "deck" ? (
              <div
                className="dh-home-composer__menu dh-home-composer__menu--right"
                role="menu"
                aria-label="Choose a deck"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="dh-menu-row"
                  onClick={() => {
                    setDeckId(null);
                    setMenu(null);
                  }}
                >
                  <i className="ri-add-line" aria-hidden />
                  New deck
                </button>
                <div className="dh-menu-sep" />
                {decks.map((deck) => (
                  <button
                    key={deck.id}
                    type="button"
                    role="menuitem"
                    className="dh-menu-row"
                    onClick={() => {
                      setDeckId(deck.id);
                      setMenu(null);
                    }}
                  >
                    <i className="ri-folder-3-line" aria-hidden />
                    <span className="dh-home-composer__deck-label">{deck.name}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {voice.supported ? (
          <VoicePromptButton
            className="dh-home-tool"
            status={voice.status}
            levelRef={voice.levelRef}
            seconds={voice.seconds}
            disabled={!online && voice.status === "idle"}
            onToggle={voice.toggle}
          />
        ) : null}
        <button
          type="button"
          className="dh-home-composer__send"
          aria-label="Send"
          disabled={!canSend}
          onClick={send}
        >
          <i className="ri-arrow-up-line" aria-hidden />
        </button>
      </div>
      <ComposerSourceDialog
        mode={dialog}
        // Connecting Notion or Drive leaves the page; Create is where it carries on.
        returnTo="/create?new=1"
        onClose={() => setDialog(null)}
        onAttach={(attachment) => attach({ attachments: [attachment], error: null })}
      />
    </div>
  );
});
