"use client";

import {
  buildOcclusionCardFront,
  imageUrlFromCardFields,
  occlusionHeaderFromFront,
  parseImageOcclusionData,
  type ImageOcclusionData,
} from "@deephaus/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OcclusionFocusEditor } from "@/components/image-occlusion/occlusion-focus-editor";
import { OcclusionPanelEditor } from "@/components/image-occlusion/occlusion-panel-editor";
import { useOcclusionEditor } from "@/components/image-occlusion/use-occlusion-editor";
import { apiFetch } from "@/lib/api/fetch";
import { occlusionDataEqual } from "@/lib/occlusion/sync-occlusion-data";
import "./image-occlusion.css";

type Props = {
  cardId: string;
  front: string | null;
  back: string | null;
  occlusionData: unknown;
  disabled?: boolean;
  onChange: (patch: {
    type: "image-occlusion";
    front: string;
    back: string | null;
    occlusion_data: ImageOcclusionData;
  }) => void;
};

const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";

function occlusionDataFromProps(
  occlusionData: unknown,
  imageUrl: string | null,
): ImageOcclusionData | null {
  const parsed = parseImageOcclusionData(occlusionData);
  if (parsed) return parsed;
  if (imageUrl) return { imageUrl, rects: [] };
  return null;
}

function isImageFile(file: File): boolean {
  if (!file.type.startsWith("image/") || file.type.includes("svg")) return false;
  return (
    IMAGE_ACCEPT.split(",").some((type) => type === file.type) ||
    /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)
  );
}

/** Screenshots often land in `items`, not `files`. */
function imageFileFromDataTransfer(data: DataTransfer | null | undefined): File | null {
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

/**
 * An image-occlusion card's fields, edited in place (Cards panel, card
 * overlay, study Edit). The expand button opens the same boxes in the focus
 * editor; both share one undo history, and edits save as they happen.
 */
export function ImageOcclusionCardSection({
  cardId,
  front,
  back,
  occlusionData,
  disabled,
  onChange,
}: Props) {
  const imageUrl = useMemo(
    () => parseImageOcclusionData(occlusionData)?.imageUrl ?? imageUrlFromCardFields(front, back),
    [occlusionData, front, back],
  );

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [data, setData] = useState<ImageOcclusionData | null>(() =>
    occlusionDataFromProps(occlusionData, imageUrl),
  );
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [header, setHeader] = useState(() => occlusionHeaderFromFront(front));
  const [backExtra, setBackExtra] = useState(() => back ?? "");
  const [expanded, setExpanded] = useState(false);

  const lastEmittedRef = useRef<string | null>(null);
  const userEditRef = useRef(false);
  const cardIdRef = useRef(cardId);

  const emit = useCallback(
    (next: ImageOcclusionData, nextHeader = header, nextBack = backExtra) => {
      lastEmittedRef.current = JSON.stringify(next);
      onChangeRef.current({
        type: "image-occlusion",
        front: buildOcclusionCardFront(next.imageUrl, nextHeader),
        back: nextBack.trim() ? nextBack : null,
        occlusion_data: next,
      });
    },
    [header, backExtra],
  );

  useEffect(() => {
    const isNewCard = cardIdRef.current !== cardId;
    if (isNewCard) {
      cardIdRef.current = cardId;
      userEditRef.current = false;
      const nextData = occlusionDataFromProps(occlusionData, imageUrl);
      setData(nextData);
      setHeader(occlusionHeaderFromFront(front));
      setBackExtra(back ?? "");
      setDetectError(null);
      setUploadError(null);
      setExpanded(false);
      lastEmittedRef.current = nextData ? JSON.stringify(nextData) : null;
      return;
    }
    if (userEditRef.current) return;

    const nextData = occlusionDataFromProps(occlusionData, imageUrl);
    setData((prev) => (occlusionDataEqual(prev, nextData) ? prev : nextData));
    if (nextData) {
      lastEmittedRef.current = JSON.stringify(nextData);
    }
    const nextHeader = occlusionHeaderFromFront(front);
    setHeader((prev) => (prev === nextHeader ? prev : nextHeader));
  }, [cardId, occlusionData, imageUrl, front, back]);

  const handleEditorChange = useCallback((next: ImageOcclusionData) => {
    userEditRef.current = true;
    setData(next);
  }, []);

  const editor = useOcclusionEditor(data, handleEditorChange);

  useEffect(() => {
    if (!data || !userEditRef.current) return;

    const serialized = JSON.stringify(data);
    if (serialized === lastEmittedRef.current) {
      userEditRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      userEditRef.current = false;
      emit(data);
    }, 280);
    return () => clearTimeout(timer);
  }, [data, emit]);

  const applyUploadedImage = useCallback(
    (url: string) => {
      const next: ImageOcclusionData = { imageUrl: url, rects: [], ...(data?.mode ? { mode: data.mode } : {}) };
      userEditRef.current = false;
      setData(next);
      setUploadError(null);
      setDetectError(null);
      emit(next);
    },
    [data?.mode, emit],
  );

  const uploadImageFile = useCallback(
    async (file: File) => {
      if (disabled || uploading) return;
      if (!isImageFile(file)) {
        setUploadError("Unsupported image type. Use JPEG, PNG, WebP, or GIF.");
        return;
      }

      setUploading(true);
      setUploadError(null);
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch(`/api/cards/${cardId}/media`, {
          method: "POST",
          credentials: "include",
          body: form,
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? "Upload failed");
        }
        const body = (await res.json()) as { url: string };
        applyUploadedImage(body.url);
      } catch (cause) {
        setUploadError(cause instanceof Error ? cause.message : "Upload failed");
      } finally {
        setUploading(false);
      }
    },
    [applyUploadedImage, cardId, disabled, uploading],
  );

  useEffect(() => {
    if (disabled || data) return;

    function onPaste(event: ClipboardEvent) {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const image = imageFileFromDataTransfer(event.clipboardData);
      if (!image) return;
      event.preventDefault();
      void uploadImageFile(image);
    }

    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [data, disabled, uploadImageFile]);

  async function runDetect() {
    setDetecting(true);
    setDetectError(null);
    try {
      const res = await apiFetch(`/api/cards/${cardId}/occlusion/auto-detect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ occlusion_data: data }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setDetectError(
          typeof body?.error === "string"
            ? body.error
            : res.status === 401
              ? "Your session expired. Refresh the page and sign in again."
              : "Detect labels failed.",
        );
        return;
      }
      const body = (await res.json()) as { occlusion_data: ImageOcclusionData; added?: number; engine?: "model" | "ocr" };
      // The route has already saved the result; record it here without re-saving.
      userEditRef.current = false;
      lastEmittedRef.current = JSON.stringify(body.occlusion_data);
      editor.applyDetection(body.occlusion_data, body.added ?? body.occlusion_data.rects.length, body.engine);
      emit(body.occlusion_data);
    } catch {
      setDetectError("Detect labels failed. Check your connection and try again.");
    } finally {
      setDetecting(false);
    }
  }

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept={IMAGE_ACCEPT}
      style={{ display: "none" }}
      disabled={disabled || uploading}
      onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void uploadImageFile(file);
        event.target.value = "";
      }}
    />
  );

  if (!imageUrl || !data) {
    return (
      <div className="io-section">
        {fileInput}
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-disabled={disabled || uploading}
          aria-label="Upload an image for occlusion"
          className={`io-drop${dragOver ? " is-over" : ""}${disabled || uploading ? " is-disabled" : ""}`}
          onClick={() => {
            if (!disabled && !uploading) fileInputRef.current?.click();
          }}
          onKeyDown={(event) => {
            if (disabled || uploading) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragEnter={(event) => {
            event.preventDefault();
            if (!disabled) setDragOver(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            if (!disabled) setDragOver(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragOver(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragOver(false);
            if (disabled) return;
            const image = imageFileFromDataTransfer(event.dataTransfer);
            if (image) void uploadImageFile(image);
          }}
        >
          <i className={uploading ? "ri-loader-4-line icon-spin" : "ri-image-add-line"} aria-hidden />
          <span className="io-drop__title">{uploading ? "Uploading picture…" : "Add a diagram or picture"}</span>
          <span className="io-drop__hint">Choose a file, paste a screenshot or drop it here · JPEG, PNG, WebP or GIF up to 5 MB</span>
        </div>
        {uploadError ? (
          <p role="alert" className="io-section__error">
            {uploadError}
          </p>
        ) : null}
      </div>
    );
  }

  const busy = disabled || uploading;

  return (
    <div className="io-section">
      {fileInput}
      <OcclusionPanelEditor
        editor={editor}
        disabled={busy}
        detecting={detecting}
        onDetect={() => void runDetect()}
        onExpand={() => setExpanded(true)}
      />
      {detectError ? (
        <p role="alert" className="io-section__error">
          {detectError}
        </p>
      ) : null}
      <div className="io-section__meta">
        <span>
          <strong>
            {editor.groups.length} card{editor.groups.length === 1 ? "" : "s"}
          </strong>
        </span>
        <button type="button" disabled={busy} onClick={() => fileInputRef.current?.click()}>
          <i className={uploading ? "ri-loader-4-line icon-spin" : "ri-image-edit-line"} aria-hidden />
          {uploading ? "Uploading…" : "Change picture"}
        </button>
      </div>
      <label className="io-section__field">
        <span className="field-label">Title</span>
        <input
          className="input"
          value={header}
          disabled={busy}
          placeholder="Shown above the picture (optional)"
          onChange={(event) => {
            setHeader(event.target.value);
            emit(data, event.target.value);
          }}
        />
      </label>
      <label className="io-section__field">
        <span className="field-label">Back extra</span>
        <textarea
          className="input"
          rows={2}
          value={backExtra}
          disabled={busy}
          placeholder="Shown with the answer (optional)"
          onChange={(event) => {
            setBackExtra(event.target.value);
            emit(data, header, event.target.value);
          }}
        />
      </label>
      {uploadError ? (
        <p role="alert" className="io-section__error">
          {uploadError}
        </p>
      ) : null}
      {expanded ? (
        <OcclusionFocusEditor
          editor={editor}
          title={header}
          subtitle="Image occlusion · saves as you go"
          onTitleChange={(title) => {
            setHeader(title);
            emit(data, title);
          }}
          onClose={() => setExpanded(false)}
          onDetect={() => void runDetect()}
          detecting={detecting}
          disabled={busy}
          primaryLabel="Done"
          onPrimary={() => setExpanded(false)}
          error={detectError}
        />
      ) : null}
    </div>
  );
}
