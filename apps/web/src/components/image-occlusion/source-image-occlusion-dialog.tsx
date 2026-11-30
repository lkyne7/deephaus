"use client";

import {
  buildOcclusionCardFront,
  type ImageOcclusionData,
} from "@deephaus/shared";
import { useCallback, useEffect, useState } from "react";
import { OcclusionFocusEditor } from "@/components/image-occlusion/occlusion-focus-editor";
import { useOcclusionEditor } from "@/components/image-occlusion/use-occlusion-editor";
import { apiFetch } from "@/lib/api/fetch";

export type SourceImageOcclusionTarget = {
  sourceId: string;
  imageUrl: string;
  sourceRef: string | null;
};

type Props = {
  target: SourceImageOcclusionTarget;
  disabled?: boolean;
  onClose: () => void;
  onCreate: (payload: {
    front: string;
    occlusionData: ImageOcclusionData;
    sourceId: string;
    sourceRef: string | null;
  }) => Promise<void>;
};

type Detection = { occlusion_data: ImageOcclusionData; added: number; engine?: "model" | "ocr" };

const pendingDetectionRequests = new Map<string, Promise<Detection>>();

function detectSourceImage(target: SourceImageOcclusionTarget): Promise<Detection> {
  const key = `${target.sourceId}\n${target.imageUrl}`;
  const existing = pendingDetectionRequests.get(key);
  if (existing) return existing;

  const request = apiFetch(
    `/api/sources/${target.sourceId}/occlusion/auto-detect`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageUrl: target.imageUrl }),
    },
  )
    .then(async (response) => {
      const body = (await response.json().catch(() => null)) as
        | (Partial<Detection> & { error?: string })
        | null;
      if (!response.ok || !body?.occlusion_data) {
        throw new Error(body?.error ?? "Could not find labels in this picture.");
      }
      return {
        occlusion_data: body.occlusion_data,
        added: body.added ?? body.occlusion_data.rects.length,
        engine: body.engine,
      };
    })
    .finally(() => {
      pendingDetectionRequests.delete(key);
    });

  pendingDetectionRequests.set(key, request);
  return request;
}

/**
 * Make an image-occlusion card from a picture in a source: the focus editor
 * opens on the picture, labels are detected straight away, and the person
 * checks them before creating the card.
 */
export function SourceImageOcclusionDialog({
  target,
  disabled = false,
  onClose,
  onCreate,
}: Props) {
  const [data, setData] = useState<ImageOcclusionData>({ imageUrl: target.imageUrl, rects: [] });
  const [title, setTitle] = useState(target.sourceRef ?? "");
  const [detecting, setDetecting] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editor = useOcclusionEditor(data, setData);
  const applyDetection = editor.applyDetection;

  const detect = useCallback(async () => {
    setDetecting(true);
    setError(null);
    try {
      const result = await detectSourceImage(target);
      applyDetection(result.occlusion_data, result.added, result.engine);
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : "Could not find labels in this picture."} You can still draw boxes yourself.`,
      );
    } finally {
      setDetecting(false);
    }
  }, [applyDetection, target]);

  useEffect(() => {
    setData({ imageUrl: target.imageUrl, rects: [] });
    setTitle(target.sourceRef ?? "");
    void detect();
    // Detect once per picture; `detect` changes identity with the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.imageUrl, target.sourceId, target.sourceRef]);

  const cardCount = editor.groups.length;

  async function createCard() {
    if (creating || cardCount === 0) return;
    setCreating(true);
    setError(null);
    try {
      await onCreate({
        front: buildOcclusionCardFront(data.imageUrl, title.trim()),
        occlusionData: data,
        sourceId: target.sourceId,
        sourceRef: target.sourceRef,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the occlusion card.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <OcclusionFocusEditor
      editor={editor}
      title={title}
      onTitleChange={setTitle}
      subtitle={target.sourceRef ? `From ${target.sourceRef} · New image occlusion` : "New image occlusion"}
      onClose={onClose}
      onDetect={() => void detect()}
      detecting={detecting}
      disabled={disabled || creating}
      primaryLabel={cardCount === 0 ? "Create cards" : `Create ${cardCount} card${cardCount === 1 ? "" : "s"}`}
      onPrimary={() => void createCard()}
      primaryDisabled={disabled || cardCount === 0}
      primaryBusy={creating}
      error={error}
    />
  );
}
