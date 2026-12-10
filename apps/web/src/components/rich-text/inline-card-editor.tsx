"use client";

import {
  buildCardRichTextContent,
  getCardEditorExtensions,
  looksLikeMarkdownPaste,
  markdownToRichTextJson,
  normalizeEditorValue,
  richTextEditorKeydownProps,
  type CardRichTextContent,
} from "@deephaus/rich-text";
import type { Editor } from "@tiptap/react";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useLayoutEffect,
  useState,
} from "react";
import { AudioRecorderDialog } from "@/components/audio-recorder-dialog";
import { ImageEditor } from "@/components/image-editor/image-editor";
import { downloadImage } from "@/lib/image-editor/render";
import { replaceEditedImage, type ImageTarget } from "@/lib/image-editor/replace-image";
import { FloatingEditorToolbar } from "./floating-editor-toolbar";
import { LinkHoverEditor } from "./link-hover-editor";
import "./rich-text.css";

export type InlineCardEditorProps = {
  value?: string | CardRichTextContent | null;
  onChange: (content: CardRichTextContent) => void;
  placeholder?: string;
  ariaLabel?: string;
  readOnly?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** When false, cloze marks, shortcuts, and toolbar controls are disabled. */
  clozeEnabled?: boolean;
  /** When this changes the editor instance is recreated (e.g. card id + field). */
  instanceKey?: string;
  /**
   * Upload an image file and return a public URL. When provided, the editor
   * supports insert-image (toolbar), paste, and drop — same as source/notes.
   */
  uploadImage?: (file: File) => Promise<string>;
  /**
   * Upload an audio clip and return a public URL. When provided, the editor
   * supports insert-audio and record (toolbar), plus paste and drop of audio files.
   */
  uploadAudio?: (file: File) => Promise<string>;
  /** Opens the text-to-speech dialog; the caller inserts the resulting clip. */
  onGenerateSpeech?: () => void;
};

const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";
const AUDIO_ACCEPT =
  "audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/ogg,audio/wav,audio/x-wav,audio/webm,.mp3,.m4a,.aac,.ogg,.wav,.webm";

function isAudioFile(file: File): boolean {
  return file.type.startsWith("audio/") || /\.(mp3|m4a|aac|ogg|oga|opus|wav|webm)$/i.test(file.name);
}

function audioFileFromDataTransfer(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const file of Array.from(data.files ?? [])) {
    if (isAudioFile(file)) return file;
  }
  return null;
}

/** A clip's label in the card: the file name without its extension. */
function audioTitleFromFile(file: File): string {
  const base = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
  if (/^recording \d+$/i.test(base)) return "Recording";
  return base || "Audio";
}
type ImageActionDetail = {
  action: "crop" | "download";
  src: string;
  pos: number;
};

function isImageFile(file: File): boolean {
  if (!file.type.startsWith("image/") || file.type.includes("svg"))
    return false;
  return (
    IMAGE_ACCEPT.split(",").some((t) => t === file.type) ||
    /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)
  );
}

/** Screenshots often land in `items`, not `files`. */
function imageFileFromDataTransfer(
  data: DataTransfer | null | undefined,
): File | null {
  if (!data) return null;
  if (data.items?.length) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== "file") continue;
      if (!item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file && isImageFile(file)) return file;
    }
  }
  if (data.files?.length) {
    return Array.from(data.files).find(isImageFile) ?? null;
  }
  return null;
}

export function InlineCardEditor({
  instanceKey = "default",
  clozeEnabled = false,
  ...props
}: InlineCardEditorProps) {
  // Remount when instance or cloze mode changes — extensions are fixed at create time.
  const mountKey = `${instanceKey}:${clozeEnabled ? "cloze" : "plain"}`;
  return (
    <InlineCardEditorInner
      key={mountKey}
      instanceKey={mountKey}
      clozeEnabled={clozeEnabled}
      {...props}
    />
  );
}

function InlineCardEditorInner({
  instanceKey = "default",
  value,
  onChange,
  placeholder = "Write card content…",
  ariaLabel,
  readOnly = false,
  autoFocus = false,
  className,
  clozeEnabled = false,
  uploadImage,
  uploadAudio,
  onGenerateSpeech,
}: InlineCardEditorProps) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const uploadImageRef = useRef(uploadImage);
  uploadImageRef.current = uploadImage;
  const uploadAudioRef = useRef(uploadAudio);
  uploadAudioRef.current = uploadAudio;
  const audioInputRef = useRef<HTMLInputElement>(null);
  const [recorderOpen, setRecorderOpen] = useState(false);

  const editorRef = useRef<Editor | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const formatPluginKey = `formatToolbar:${instanceKey}`;
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<ImageTarget | null>(null);

  const normalized = useMemo(() => normalizeEditorValue(value), [value]);
  const initialContent = normalized.json;

  const extensions = useMemo(
    () => getCardEditorExtensions({ placeholder, clozeEnabled }),
    [placeholder, clozeEnabled],
  );

  const lastExternalMarkdown = useRef(normalized.markdown);

  const insertUploadedImage = useCallback(async (file: File) => {
    const upload = uploadImageRef.current;
    const active = editorRef.current;
    if (!upload || !active || active.isDestroyed || !isImageFile(file))
      return false;
    setUploading(true);
    setUploadError(null);
    try {
      const url = await upload(file);
      if (!mountedRef.current || active.isDestroyed) return true;
      // Image commands come from @deephaus/rich-text; cast the chain locally.
      (
        active.chain().focus() as unknown as {
          setImage: (attrs: { src: string; alt?: string }) => {
            run: () => boolean;
          };
        }
      )
        .setImage({ src: url, alt: file.name || "image" })
        .run();
      return true;
    } catch (error) {
      if (mountedRef.current) {
        setUploadError(
          error instanceof Error ? error.message : "Upload failed",
        );
      }
      return true;
    } finally {
      if (mountedRef.current) setUploading(false);
    }
  }, []);

  const insertUploadedAudio = useCallback(async (file: File) => {
    const upload = uploadAudioRef.current;
    const active = editorRef.current;
    if (!upload || !active || active.isDestroyed || !isAudioFile(file)) return false;
    setUploading(true);
    setUploadError(null);
    try {
      const url = await upload(file);
      if (!mountedRef.current || active.isDestroyed) return true;
      // The audio command comes from @deephaus/rich-text; cast the chain locally.
      (
        active.chain().focus() as unknown as {
          setAudioClip: (attrs: { src: string; title?: string }) => { run: () => boolean };
        }
      )
        .setAudioClip({ src: url, title: audioTitleFromFile(file) })
        .run();
      return true;
    } catch (error) {
      if (mountedRef.current) {
        setUploadError(error instanceof Error ? error.message : "Upload failed");
      }
      return true;
    } finally {
      if (mountedRef.current) setUploading(false);
    }
  }, []);

  const editor = useEditor({
    extensions,
    content: initialContent,
    editable: !readOnly,
    autofocus: autoFocus ? "end" : false,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      ...richTextEditorKeydownProps(() => editorRef.current, {
        headings: false,
        cloze: clozeEnabled,
        link: true,
      }),
      attributes: {
        class: "dh-inline-card-editor__prosemirror",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": ariaLabel ?? placeholder,
      },
      handlePaste: (_view, event) => {
        const activeEditor = editorRef.current;
        if (!activeEditor) return false;

        if (uploadImageRef.current) {
          const image = imageFileFromDataTransfer(event.clipboardData);
          if (image) {
            event.preventDefault();
            void insertUploadedImage(image);
            return true;
          }
        }
        if (uploadAudioRef.current) {
          const audio = audioFileFromDataTransfer(event.clipboardData);
          if (audio) {
            event.preventDefault();
            void insertUploadedAudio(audio);
            return true;
          }
        }

        const text = event.clipboardData?.getData("text/plain")?.trim();
        if (!text || !looksLikeMarkdownPaste(text)) return false;
        event.preventDefault();
        const json = markdownToRichTextJson(text);
        activeEditor.commands.insertContent(json.content ?? []);
        return true;
      },
      handleDrop: (_view, event) => {
        const image = uploadImageRef.current ? imageFileFromDataTransfer(event.dataTransfer) : null;
        if (image) {
          event.preventDefault();
          void insertUploadedImage(image);
          return true;
        }
        const audio = uploadAudioRef.current ? audioFileFromDataTransfer(event.dataTransfer) : null;
        if (!audio) return false;
        event.preventDefault();
        void insertUploadedAudio(audio);
        return true;
      },
    },
    onUpdate: ({ editor: activeEditor }) => {
      const content = buildCardRichTextContent(activeEditor.getJSON());
      // Tiptap also reports an update when typing is switched on, so opening a
      // card came through here. Sending the editor's own spelling of its text
      // would save an edit nobody made, and in a followed deck that stops the
      // card taking the deck's updates.
      if (content.markdown === lastExternalMarkdown.current) return;
      lastExternalMarkdown.current = content.markdown;

      // The autosave hook debounces network writes. Hand off edits immediately
      // so switching cards cannot cancel an unpublished editor change.
      onChangeRef.current(content);
    },
  });

  useEffect(() => {
    editorRef.current = editor ?? null;
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || readOnly) return;
    const root = editor.view.dom;
    const onImageAction = (event: Event) => {
      const detail = (event as CustomEvent<ImageActionDetail>).detail;
      if (!detail?.src || !Number.isInteger(detail.pos)) return;
      if (detail.action === "crop") {
        setEditTarget({ src: detail.src, pos: detail.pos });
      } else {
        const attrs = editor.state.doc.nodeAt(detail.pos)?.attrs;
        const filename =
          (typeof attrs?.alt === "string" && attrs.alt.trim()) || "card-image";
        void downloadImage(detail.src, filename);
      }
    };
    root.addEventListener("deephaus:image-action", onImageAction);
    return () =>
      root.removeEventListener("deephaus:image-action", onImageAction);
  }, [editor, readOnly]);

  const saveEditedImage = useCallback(
    async (file: File) => {
      const upload = uploadImageRef.current;
      const active = editorRef.current;
      if (!upload || !active || active.isDestroyed || !editTarget) return;
      setUploading(true);
      setUploadError(null);
      try {
        const url = await upload(file);
        replaceEditedImage(active, editTarget, url);
      } finally {
        setUploading(false);
      }
    },
    [editTarget],
  );

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !mountedRef.current) return;
    // Our own edit handed back as the value. Compared as written: text part of
    // the way through typing ("a  b", "http://a") can read back as something
    // else, and replacing the document would lose it and move the caret.
    if (value === lastExternalMarkdown.current) return;
    if (normalized.markdown === lastExternalMarkdown.current) return;
    lastExternalMarkdown.current = normalized.markdown;
    editor.commands.setContent(normalized.json, false);
  }, [editor, normalized.json, normalized.markdown, value]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(!readOnly && !uploading);
  }, [editor, readOnly, uploading]);

  const busy = readOnly || uploading;

  return (
    <div
      className={`dh-inline-card-editor${busy ? " dh-inline-card-editor--readonly" : ""}${className ? ` ${className}` : ""}`}
      onBlur={() => {
        if (!editor || editor.isDestroyed || !mountedRef.current) return;
        const content = buildCardRichTextContent(editor.getJSON());
        // Nothing typed since the last hand-off: the card stays as it was written.
        if (content.markdown === lastExternalMarkdown.current) return;
        lastExternalMarkdown.current = content.markdown;
        onChangeRef.current(content);
      }}
    >
      {uploadImage ? (
        <input
          ref={fileInputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          style={{ display: "none" }}
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void insertUploadedImage(file);
            event.target.value = "";
          }}
        />
      ) : null}
      {uploadAudio ? (
        <input
          ref={audioInputRef}
          type="file"
          accept={AUDIO_ACCEPT}
          style={{ display: "none" }}
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void insertUploadedAudio(file);
            event.target.value = "";
          }}
        />
      ) : null}
      {uploadAudio ? (
        <AudioRecorderDialog
          open={recorderOpen}
          onClose={() => setRecorderOpen(false)}
          onRecorded={async (file) => {
            await insertUploadedAudio(file);
          }}
        />
      ) : null}
      {editor ? (
        <div className="dh-inline-card-editor__menus">
          <FloatingEditorToolbar
            editor={editor}
            disabled={busy}
            clozeEnabled={clozeEnabled}
            menuPluginKey={formatPluginKey}
            onInsertImage={
              uploadImage
                ? () => {
                    fileInputRef.current?.click();
                  }
                : undefined
            }
            onInsertAudio={
              uploadAudio
                ? () => {
                    audioInputRef.current?.click();
                  }
                : undefined
            }
            onRecordAudio={uploadAudio ? () => setRecorderOpen(true) : undefined}
            onGenerateSpeech={uploadAudio ? onGenerateSpeech : undefined}
          />
          {!busy ? <LinkHoverEditor editor={editor} /> : null}
        </div>
      ) : null}
      <div className="dh-inline-card-editor__content">
        {editor ? <EditorContent editor={editor} /> : null}
      </div>
      {uploading ? (
        <div className="dh-inline-card-editor__upload-status">
          Uploading image…
        </div>
      ) : null}
      {uploadError ? (
        <div className="dh-inline-card-editor__upload-error">{uploadError}</div>
      ) : null}
      {editTarget ? (
        <ImageEditor
          imageUrl={editTarget.src}
          onClose={() => setEditTarget(null)}
          onSave={saveEditedImage}
        />
      ) : null}
    </div>
  );
}
