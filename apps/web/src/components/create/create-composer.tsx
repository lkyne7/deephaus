"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useDraftText, type DraftStore } from "@/components/create/draft-store";
import { AnkiLogo, QuizletLogo } from "@/components/brand-logos";
import { DeckMenu } from "@/components/create/deck-menu";
import {
  CardSettingsMenu,
  cardSettingsSummary,
  type GenerationControls,
} from "@/components/create/card-settings-menu";
import {
  ComposerSourceDialog,
  type ComposerSourceDialogMode,
} from "@/components/create/composer-source-dialog";
import {
  DOCUMENT_SIZE_HINT,
  IMAGE_SIZE_HINT,
  PASTE_AS_SOURCE_MIN_CHARS,
  VIDEO_SIZE_HINT,
  attachmentDetail,
  attachmentFromFile,
  attachmentFromUrl,
  attachmentIcon,
  attachmentTitle,
  newAttachmentId,
  type ComposerAttachment,
} from "@/components/create/composer-sources";
import { DOCUMENT_ACCEPT, IMAGE_ACCEPT, MEDIA_ACCEPT } from "@/lib/sources/file-types";
import { appendTranscript, useVoicePrompt } from "@/lib/voice/use-voice-prompt";
import { VoicePromptButton } from "@/components/voice-prompt-button";
import "@/components/create/create-chat.css";

export type { GenerationControls };

/** What a text-only message does in a deck that already has cards. */
export type ComposerIntent = "edit" | "generate";

export type CreateComposerHandle = {
  focus: () => void;
  openSourceMenu: () => void;
  addFiles: (files: File[]) => void;
  /** Start adding one kind of source: a file picker or its link dialog. */
  addSource: (action: ComposerSourceAction) => void;
};

type Props = {
  /** `start` is the centered first screen; `docked` sits under the conversation. */
  variant: "start" | "docked";
  /** The message text; the composer subscribes to it (see draft-store). */
  draft: DraftStore;
  attachments: ComposerAttachment[];
  onAttachmentsChange: (next: ComposerAttachment[]) => void;
  placeholder: string;
  controls: GenerationControls;
  /** Deck picker shown on the start screen. */
  deckPicker?: {
    label: string;
    decks: Array<{ id: string; name: string }>;
    onSelect: (deckId: string) => void;
  };
  /** Generation settings don't apply here, e.g. a message scoped to selected cards. */
  hideSettings?: boolean;
  /** Cards a text-only message is scoped to (a selection or a single card). */
  scope?: { label: string; onClear: () => void } | null;
  /** A passage selected in a source, attached to the next message. */
  quote?: { label: string; title?: string; onClear: () => void } | null;
  /** Edit-vs-generate choice, shown only when both are possible. */
  intent?: {
    value: ComposerIntent;
    /** Menu wording; the pill itself stays short so the row fits. */
    editLabel: string;
    /** Menu wording for new cards, e.g. naming the one source they'll come from. */
    generateLabel?: string;
    /** What the pill says this message will act on, e.g. "New cards". */
    pillLabel?: string;
    /** What it acts on, after the label, e.g. a source's name. Truncates first. */
    pillDetail?: string;
    onChange: (next: ComposerIntent) => void;
  } | null;
  canSend: boolean;
  /** Generation or an edit is running: sending waits until it finishes. */
  working?: boolean;
  workingLabel?: string;
  /** Ends the running reply or generation; absent for work that can't be stopped. */
  onStop?: () => void;
  /** What Stop does, for its tooltip. */
  stopLabel?: string;
  stopping?: boolean;
  /** Where OAuth connect flows (Notion, Drive) should return to. */
  returnTo: string;
  onSend: () => void;
  /** Store the attached sources without generating cards. */
  onAddSourcesOnly?: () => void;
  onImport: (mode: "anki" | "quizlet") => void;
};

const SOURCE_SHORTCUTS: Array<{ id: SourceAction; label: string; icon: string }> = [
  { id: "document", label: "Document", icon: "ri-file-text-line" },
  { id: "image", label: "Photo", icon: "ri-image-line" },
  { id: "website", label: "Website", icon: "ri-global-line" },
  { id: "youtube", label: "YouTube", icon: "ri-youtube-line" },
  { id: "notion", label: "Notion", icon: "ri-notion-line" },
  { id: "drive", label: "Drive", icon: "ri-drive-line" },
];

type SourceAction = "document" | "video" | "image" | ComposerSourceDialogMode;
export type ComposerSourceAction = SourceAction;

/** Close a popover on outside click or Escape. */
function useDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  return ref;
}

/**
 * Chat-style composer for the Create page. Holds the message, the attached
 * sources, and the generation settings; the parent decides what sending does.
 */
export const CreateComposer = forwardRef<CreateComposerHandle, Props>(function CreateComposer(
  {
    variant,
    draft,
    attachments,
    onAttachmentsChange,
    placeholder,
    controls,
    deckPicker,
    hideSettings = false,
    scope,
    quote,
    intent,
    canSend,
    working = false,
    workingLabel,
    onStop,
    stopLabel = "Stop",
    stopping = false,
    returnTo,
    onSend,
    onAddSourcesOnly,
    onImport,
  },
  ref,
) {
  const text = useDraftText(draft);
  const onTextChange = draft.set;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [menu, setMenu] = useState<"sources" | "settings" | "deck" | "intent" | null>(null);
  const [dialogMode, setDialogMode] = useState<ComposerSourceDialogMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const closeMenu = useCallback(() => setMenu(null), []);
  const sourcesRef = useDismiss(menu === "sources", closeMenu);
  const settingsRef = useDismiss(menu === "settings", closeMenu);
  const deckRef = useDismiss(menu === "deck", closeMenu);
  const intentRef = useDismiss(menu === "intent", closeMenu);
  const menuPlacement = variant === "start" ? "down" : "up";
  const textRef = useRef(text);
  textRef.current = text;
  const voice = useVoicePrompt((transcript) => {
    onTextChange(appendTranscript(textRef.current, transcript));
    inputRef.current?.focus();
  });

  // Ready to type on arrival, but don't pop the keyboard open on touch devices.
  useEffect(() => {
    if (window.matchMedia("(hover: hover)").matches) inputRef.current?.focus();
  }, []);

  const composerElRef = useRef<HTMLDivElement>(null);
  const [menuMaxHeight, setMenuMaxHeight] = useState<number | null>(null);

  // Menus hang off the composer; cap them to the room left in the viewport so
  // a tall one scrolls instead of running off screen.
  useLayoutEffect(() => {
    if (!menu || !composerElRef.current) return;
    const rect = composerElRef.current.getBoundingClientRect();
    const room = menuPlacement === "down" ? window.innerHeight - rect.bottom : rect.top;
    setMenuMaxHeight(Math.max(180, room - 24));
  }, [menu, menuPlacement]);

  const addAttachments = useCallback(
    (next: ComposerAttachment[]) => {
      if (next.length === 0) return;
      onAttachmentsChange([...attachmentsRef.current, ...next]);
    },
    [onAttachmentsChange],
  );

  const addFiles = useCallback(
    (files: File[]) => {
      const accepted: ComposerAttachment[] = [];
      let firstError: string | null = null;
      for (const file of files) {
        const result = attachmentFromFile(file);
        if ("attachment" in result) accepted.push(result.attachment);
        else firstError ??= result.error;
      }
      setError(firstError);
      addAttachments(accepted);
    },
    [addAttachments],
  );

  const runSourceActionRef = useRef(runSourceAction);
  runSourceActionRef.current = runSourceAction;

  useImperativeHandle(
    ref,
    () => ({
      focus: () => inputRef.current?.focus(),
      openSourceMenu: () => {
        inputRef.current?.focus();
        setMenu("sources");
      },
      addFiles,
      addSource: (action) => runSourceActionRef.current(action),
    }),
    [addFiles],
  );

  // Grow the textarea with its content up to the CSS max-height, and only show
  // a scrollbar once the text is taller than that. Width changes (a resized
  // pane) rewrap the text, so measure again then too.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      const max = parseFloat(getComputedStyle(el).maxHeight) || Infinity;
      el.style.height = `${Math.min(el.scrollHeight, max)}px`;
      el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
    };
    fit();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, variant]);

  function runSourceAction(action: SourceAction) {
    setMenu(null);
    setError(null);
    if (action === "document") documentInputRef.current?.click();
    else if (action === "video") videoInputRef.current?.click();
    else if (action === "image") imageInputRef.current?.click();
    else setDialogMode(action);
  }

  function handlePaste(e: ReactClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.files ?? []);
    const pasted = e.clipboardData.getData("text/plain");
    // Word and Excel put a picture of the copied text on the clipboard beside
    // the text itself, as rich text. The text is what was meant. A screenshot
    // comes alone, and a file copied from a folder brings only its plain name.
    const types = Array.from(e.clipboardData.types ?? []);
    const pictureOfText =
      pasted.trim().length > 0 &&
      (types.includes("text/html") || types.includes("text/rtf")) &&
      files.every((file) => file.type.startsWith("image/"));
    if (files.length > 0 && !pictureOfText) {
      e.preventDefault();
      addFiles(files);
      return;
    }
    const link = attachmentFromUrl(pasted);
    if (link) {
      e.preventDefault();
      setError(null);
      addAttachments([link]);
      return;
    }
    if (pasted.trim().length >= PASTE_AS_SOURCE_MIN_CHARS) {
      e.preventDefault();
      setError(null);
      addAttachments([{ id: newAttachmentId(), kind: "text", text: pasted.trim() }]);
    }
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    // Escape stops the running reply, as in Claude.
    if (e.key === "Escape" && working && onStop && !stopping) {
      e.preventDefault();
      onStop();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (canSend && !working) onSend();
  }

  function handleDrop(e: ReactDragEvent<HTMLDivElement>) {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    addFiles(Array.from(e.dataTransfer.files));
  }

  function removeAttachment(id: string) {
    onAttachmentsChange(attachments.filter((a) => a.id !== id));
  }

  function toggleExtractImages(id: string) {
    onAttachmentsChange(
      attachments.map((a) =>
        a.id === id && a.kind === "document" ? { ...a, extractImages: !a.extractImages } : a,
      ),
    );
  }

  const settingsSummary = cardSettingsSummary(controls);

  const sourceMenu = (
    <div
      role="menu"
      aria-label="Add a source"
      className={`dhc-menu dhc-menu--${menuPlacement} dhc-menu--left`}
      style={{ width: 336 }}
    >
      <MenuItem
        icon="ri-file-text-line"
        label="Upload a document"
        hint="PDF, Word, PPT, Excel"
        onClick={() => runSourceAction("document")}
      />
      <MenuItem
        icon="ri-image-line"
        label="Photo or screenshot"
        hint="PNG, JPG, WebP"
        onClick={() => runSourceAction("image")}
      />
      <MenuItem icon="ri-align-left" label="Paste text or notes" onClick={() => runSourceAction("text")} />
      <MenuItem icon="ri-global-line" label="Website link" onClick={() => runSourceAction("website")} />
      <MenuItem icon="ri-youtube-line" label="YouTube link" onClick={() => runSourceAction("youtube")} />
      <MenuItem
        icon="ri-video-line"
        label="Video or recording"
        hint="MP4, MOV, MP3, M4A"
        onClick={() => runSourceAction("video")}
      />
      <MenuItem icon="ri-notion-line" label="Notion page" onClick={() => runSourceAction("notion")} />
      <MenuItem icon="ri-drive-line" label="Google Drive file" onClick={() => runSourceAction("drive")} />
      <div className="dhc-menu__sep" />
      <MenuItem
        leading={<AnkiLogo size={16} />}
        label="Import an Anki deck"
        onClick={() => {
          setMenu(null);
          onImport("anki");
        }}
      />
      <MenuItem
        leading={<QuizletLogo size={16} />}
        label="Import a Quizlet set"
        onClick={() => {
          setMenu(null);
          onImport("quizlet");
        }}
      />
    </div>
  );

  return (
    <div className="dhc-composer-wrap">
      <div
        ref={composerElRef}
        className={`dhc-composer dhc-composer--${variant}${dragging ? " dhc-composer--drop" : ""}`}
        style={
          menuMaxHeight ? ({ "--dhc-menu-max": `${menuMaxHeight}px` } as CSSProperties) : undefined
        }
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <input
          ref={documentInputRef}
          type="file"
          accept={DOCUMENT_ACCEPT}
          multiple
          hidden
          tabIndex={-1}
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <input
          ref={videoInputRef}
          type="file"
          accept={MEDIA_ACCEPT}
          hidden
          tabIndex={-1}
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <input
          ref={imageInputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          multiple
          hidden
          tabIndex={-1}
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />

        {attachments.length > 0 || scope || quote ? (
          <div className="dhc-atts">
            {quote ? (
              <span className="dhc-scope dhc-scope--quote" title={quote.title}>
                <i className="ri-double-quotes-l" aria-hidden />
                <span className="dhc-scope__label">{quote.label}</span>
                <button
                  type="button"
                  className="dhc-att__remove"
                  onClick={quote.onClear}
                  aria-label="Remove the attached passage"
                >
                  <i className="ri-close-line" aria-hidden />
                </button>
              </span>
            ) : null}
            {scope ? (
              <span className="dhc-scope">
                <i className="ri-checkbox-multiple-line" aria-hidden />
                <span className="dhc-scope__label">{scope.label}</span>
                <button
                  type="button"
                  className="dhc-att__remove"
                  onClick={scope.onClear}
                  aria-label="Clear card selection"
                >
                  <i className="ri-close-line" aria-hidden />
                </button>
              </span>
            ) : null}
            {attachments.map((attachment) => (
              <div key={attachment.id} className="dhc-att">
                <span className="dhc-att__icon">
                  <i className={attachmentIcon(attachment)} aria-hidden />
                </span>
                <span className="dhc-att__text">
                  <span className="dhc-att__title" title={attachmentTitle(attachment)}>
                    {attachmentTitle(attachment)}
                  </span>
                  <span className="dhc-att__detail">
                    {attachmentDetail(attachment)}
                    {attachment.kind === "document" ? (
                      <>
                        {" · "}
                        <button
                          type="button"
                          className="dhc-att__toggle"
                          aria-pressed={attachment.extractImages}
                          title="Extract figures and diagrams into the notes, in place"
                          onClick={() => toggleExtractImages(attachment.id)}
                        >
                          images {attachment.extractImages ? "on" : "off"}
                        </button>
                      </>
                    ) : null}
                  </span>
                </span>
                <button
                  type="button"
                  className="dhc-att__remove"
                  onClick={() => removeAttachment(attachment.id)}
                  aria-label={`Remove ${attachmentTitle(attachment)}`}
                >
                  <i className="ri-close-line" aria-hidden />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <textarea
          ref={inputRef}
          className="dhc-composer__input"
          rows={1}
          value={text}
          placeholder={attachments.length > 0 && !scope ? "Optional: what to focus on…" : placeholder}
          aria-label="Message"
          onChange={(e) => {
            setError(null);
            voice.clearError();
            onTextChange(e.target.value);
          }}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
        />

        <div className={`dhc-composer__row${intent ? " dhc-composer__row--intent" : ""}`}>
          <div ref={sourcesRef} className="dhc-menu-root">
            <button
              type="button"
              className={`dhc-tool dhc-tool--icon${menu === "sources" ? " is-open" : ""}`}
              aria-haspopup="menu"
              aria-expanded={menu === "sources"}
              aria-label="Add a source"
              title="Add a source"
              onClick={() => setMenu((current) => (current === "sources" ? null : "sources"))}
            >
              <i className="ri-add-line" aria-hidden />
            </button>
            {menu === "sources" ? sourceMenu : null}
          </div>

          {hideSettings ? null : (
            <div ref={settingsRef} className="dhc-menu-root dhc-menu-root--settings">
              <button
                type="button"
                className={`dhc-tool dhc-tool--settings${menu === "settings" ? " is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={menu === "settings"}
                aria-label={settingsSummary.ariaLabel}
                title={settingsSummary.title}
                onClick={() => setMenu((current) => (current === "settings" ? null : "settings"))}
              >
                <i className="ri-equalizer-line dhc-tool__icon" aria-hidden />
                <span className="dhc-tool__label">{settingsSummary.label}</span>
                <i className="ri-arrow-down-s-line dhc-tool__caret" aria-hidden />
              </button>
              {menu === "settings" ? (
                <CardSettingsMenu controls={controls} placement={menuPlacement} onClose={() => setMenu(null)} />
              ) : null}
            </div>
          )}

          <span className="dhc-composer__spacer" />

          {intent ? (
            <div ref={intentRef} className="dhc-menu-root dhc-menu-root--shrink dhc-menu-root--intent">
              <button
                type="button"
                className={`dhc-tool${menu === "intent" ? " is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={menu === "intent"}
                title={`What this message does: ${[
                  intent.pillLabel ?? (intent.value === "edit" ? "Edit cards" : "New cards"),
                  intent.pillDetail,
                ]
                  .filter(Boolean)
                  .join(" · ")}`}
                onClick={() => setMenu((current) => (current === "intent" ? null : "intent"))}
              >
                <i
                  className={`${intent.value === "edit" ? "ri-pencil-line" : "ri-sparkling-2-line"} dhc-tool__icon`}
                  aria-hidden
                />
                <span className="dhc-tool__label dhc-tool__label--keep">
                  {intent.pillLabel ?? (intent.value === "edit" ? "Edit cards" : "New cards")}
                </span>
                {intent.pillDetail ? (
                  <span className="dhc-tool__label dhc-tool__detail">· {intent.pillDetail}</span>
                ) : null}
                <i className="ri-arrow-down-s-line dhc-tool__caret" aria-hidden />
              </button>
              {menu === "intent" ? (
                <div
                  role="menu"
                  aria-label="What this message does"
                  className={`dhc-menu dhc-menu--${menuPlacement} dhc-menu--right`}
                  style={{ width: 300 }}
                >
                  <MenuItem
                    icon="ri-pencil-line"
                    label={intent.editLabel}
                    description="Change existing cards with your instruction."
                    active={intent.value === "edit"}
                    onClick={() => {
                      intent.onChange("edit");
                      setMenu(null);
                    }}
                  />
                  <MenuItem
                    icon="ri-sparkling-2-line"
                    label={intent.generateLabel ?? "Generate new cards"}
                    description="Add cards to this deck, guided by your instruction."
                    active={intent.value === "generate"}
                    onClick={() => {
                      intent.onChange("generate");
                      setMenu(null);
                    }}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {deckPicker ? (
            <div ref={deckRef} className="dhc-menu-root dhc-menu-root--shrink">
              <button
                type="button"
                className={`dhc-tool${menu === "deck" ? " is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={menu === "deck"}
                title="Choose a deck"
                onClick={() => setMenu((current) => (current === "deck" ? null : "deck"))}
              >
                <i className="ri-folder-3-line dhc-tool__icon" aria-hidden />
                <span className="dhc-tool__label">{deckPicker.label}</span>
                <i className="ri-arrow-down-s-line dhc-tool__caret" aria-hidden />
              </button>
              {menu === "deck" ? (
                <DeckMenu
                  decks={deckPicker.decks}
                  currentId={null}
                  placement={menuPlacement}
                  align="right"
                  onNew={() => setMenu(null)}
                  onSelect={(deckId) => {
                    setMenu(null);
                    deckPicker.onSelect(deckId);
                  }}
                />
              ) : null}
            </div>
          ) : null}

          {attachments.length > 0 && onAddSourcesOnly && !working ? (
            <button
              type="button"
              className="dhc-tool dhc-tool--add-only"
              title="Add to your sources without generating cards"
              onClick={onAddSourcesOnly}
            >
              <span className="dhc-tool__label">Add only</span>
            </button>
          ) : null}

          {voice.supported ? (
            <VoicePromptButton
              className="dhc-tool"
              status={voice.status}
              levelRef={voice.levelRef}
              seconds={voice.seconds}
              onToggle={() => {
                setError(null);
                voice.toggle();
              }}
            />
          ) : null}

          {working && onStop ? (
            <button
              type="button"
              className="dhc-send dhc-stop"
              disabled={stopping}
              onClick={() => {
                onStop();
                inputRef.current?.focus();
              }}
              aria-label={stopping ? "Stopping…" : "Stop"}
              title={stopping ? "Stopping…" : `${stopLabel} (Esc)`}
            >
              <span className="dhc-stop__square" aria-hidden />
            </button>
          ) : working ? (
            <span
              className="dhc-send dhc-working"
              role="status"
              aria-label={workingLabel ?? "Working…"}
              title={workingLabel ?? "Working…"}
            >
              <span className="dh-spinner" aria-hidden />
            </span>
          ) : (
            <button
              type="button"
              className="dhc-send"
              disabled={!canSend}
              onClick={() => {
                onSend();
                // This button is about to be swapped out; keep the cursor in the message box.
                inputRef.current?.focus();
              }}
              aria-label={attachments.length > 0 ? "Generate cards" : "Send"}
              title={attachments.length > 0 ? "Generate cards (Enter)" : "Send (Enter)"}
            >
              <i className="ri-arrow-up-line" aria-hidden />
            </button>
          )}
        </div>
      </div>

      {error ?? voice.error ? (
        <div className="notice notice-error dhc-notice" role="alert">
          <i className="ri-error-warning-line" aria-hidden />
          <span>{error ?? voice.error}</span>
        </div>
      ) : null}

      {variant === "start" && attachments.length === 0 ? (
        <div className="dhc-shortcuts">
          {SOURCE_SHORTCUTS.map((shortcut) => (
            <button
              key={shortcut.id}
              type="button"
              className="dhc-shortcut"
              title={
                shortcut.id === "document"
                  ? DOCUMENT_SIZE_HINT
                  : shortcut.id === "video"
                    ? VIDEO_SIZE_HINT
                    : shortcut.id === "image"
                      ? IMAGE_SIZE_HINT
                      : undefined
              }
              onClick={() => runSourceAction(shortcut.id)}
            >
              <i className={shortcut.icon} aria-hidden />
              {shortcut.label}
            </button>
          ))}
          <button type="button" className="dhc-shortcut" onClick={() => onImport("anki")}>
            <i className="ri-download-2-line" aria-hidden />
            Import Anki or Quizlet
          </button>
        </div>
      ) : null}

      <ComposerSourceDialog
        mode={dialogMode}
        returnTo={returnTo}
        onClose={() => setDialogMode(null)}
        onAttach={(attachment) => {
          addAttachments([attachment]);
          inputRef.current?.focus();
        }}
      />
    </div>
  );
});

function MenuItem({
  icon,
  leading,
  label,
  hint,
  description,
  active,
  onClick,
}: {
  icon?: string;
  leading?: ReactNode;
  label: string;
  hint?: string;
  description?: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`dh-menu-item${active ? " is-active" : ""}`}
      onClick={onClick}
    >
      {leading ? (
        <span className="dhc-menu__leading">{leading}</span>
      ) : icon ? (
        <i className={`${icon} dh-menu-item__icon`} aria-hidden />
      ) : null}
      <span className="dhc-menu__text">
        <span className="dh-menu-item__label">{label}</span>
        {description ? <span className="dhc-menu__desc">{description}</span> : null}
      </span>
      {hint ? <span className="dhc-menu__hint">{hint}</span> : null}
      {active ? <i className="ri-check-line dh-menu-item__check" aria-hidden /> : null}
    </button>
  );
}
