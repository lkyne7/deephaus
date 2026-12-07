import { fetchWithDeadline } from "@deephaus/shared";
import type { DraftCard, GenerationJob } from "@deephaus/shared";

function errorMessageFromBody(status: number, body: string): string {
  const trimmed = body.trim();
  try {
    const json = JSON.parse(trimmed) as { error?: string };
    if (typeof json.error === "string" && json.error.trim()) {
      return json.error.trim();
    }
  } catch {
    // Platform proxies often return plain text (e.g. "Request Entity Too Large").
  }

  if (
    status === 413 ||
    /request entity too large|payload too large|entity too large/i.test(trimmed)
  ) {
    return (
      "This file is too large for a direct browser upload (about 4 MB max on this path). " +
      "Large PDFs are uploaded to storage instead — try again, or compress the file."
    );
  }

  if (/^internal server error$/i.test(trimmed)) {
    return (
      `Server error (${status}). Try refreshing the page and importing again. ` +
      "If it persists, check the server logs."
    );
  }

  return trimmed || `Request failed (${status})`;
}

export async function readJson<T>(res: Response): Promise<T> {
  const body = await res.text();
  if (!res.ok) {
    throw new Error(errorMessageFromBody(res.status, body));
  }
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(
      body.trim()
        ? errorMessageFromBody(res.status || 500, body)
        : `Invalid server response (${res.status})`,
    );
  }
}

export async function fetchJob(
  jobId: string,
  request = fetchWithDeadline,
): Promise<GenerationJob & { card_count?: number }> {
  const res = await request(`/api/jobs/${jobId}`, { credentials: "include" });
  return readJson<GenerationJob & { card_count?: number }>(res);
}

export type GenerateResponse = {
  job: GenerationJob;
  cards: DraftCard[];
};

export type SourceExtractionJob = {
  id: string;
  source_id: string;
  status: "pending" | "processing" | "ready" | "failed";
  phase: string;
  progress: number;
  pages_total: number | null;
  pages_completed: number;
  quality_score: number | null;
  generation_job_id: string | null;
  /**
   * How starting the card run went once the file was read. With no
   * `generation_job_id`, "quota_exhausted" or "failed" means cards were asked for
   * and not made; `generation_error` says why.
   */
  generation_status?:
    | "not_requested"
    | "pending"
    | "started"
    | "quota_exhausted"
    | "failed"
    | null;
  generation_error?: string | null;
  error: string | null;
};

export type EnqueueSourceExtractionResponse = {
  source: { id: string; project_id: string };
  extraction_job: SourceExtractionJob;
};

export async function fetchSourceExtractionJob(
  jobId: string,
  request = fetchWithDeadline,
): Promise<SourceExtractionJob> {
  const res = await request(`/api/source-extractions/${jobId}`, {
    credentials: "include",
  });
  return readJson<SourceExtractionJob>(res);
}

export type AnkiImportResult = {
  decks: Array<{ id: string; name: string; cardCount: number }>;
  cardsImported: number;
  scheduledImported: number;
  suspendedImported: number;
  /** Absent from servers that predate review-history import. */
  reviewLogsImported?: number;
  mediaImported: number;
  /** Of those, files the server already had, so nothing was uploaded. Absent from older results. */
  mediaReused?: number;
  mediaSkipped: number;
  /** Images and audio that could not be uploaded after every retry. Absent from older results. */
  mediaFailed?: number;
  fsrsPresetsApplied: number;
  /** Absent from servers that predate image-occlusion import. */
  occlusionCardsImported?: number;
  occlusionCardsSkipped?: number;
  occlusionShapesSkipped?: number;
  /** Cloze deletions above c99, whose text is imported without a study card. Absent from older servers. */
  clozeOrdinalsSkipped?: number;
};

export type AnkiImportJob = {
  id: string;
  status: "pending" | "processing" | "ready" | "failed";
  phase: string | null;
  progress: number;
  error: string | null;
  result: AnkiImportResult | null;
  filename: string | null;
};

export async function fetchAnkiImportJob(
  jobId: string,
  request = fetchWithDeadline,
): Promise<AnkiImportJob> {
  const res = await request(`/api/import/anki/jobs/${jobId}`, {
    credentials: "include",
  });
  return readJson<AnkiImportJob>(res);
}

export type EnqueueAnkiImportResponse = {
  jobId: string;
  inline: boolean;
};

export type AnkiExportResult = {
  bytes: number;
  cardCount: number;
  skipped: number;
  mediaBundled: number;
  mediaSkipped: number;
  scheduledExported: number;
  suspendedExported: number;
  reviewLogsExported: number;
};

export type AnkiExportJob = {
  id: string;
  status: "pending" | "processing" | "ready" | "failed" | "expired";
  phase: string | null;
  progress: number;
  error: string | null;
  result: AnkiExportResult | null;
  filename: string;
  file_size: number | null;
  expires_at: string | null;
};

export type EnqueueAnkiExportResponse = { jobId: string; inline: boolean; filename: string };

export type AnkiExportDownload = {
  url: string;
  filename: string;
  size: number | null;
  urlExpiresAt: string;
};

export async function fetchAnkiExportJob(
  jobId: string,
  request = fetchWithDeadline,
): Promise<AnkiExportJob> {
  const res = await request(`/api/export/jobs/${jobId}`, { credentials: "include" });
  return readJson<AnkiExportJob>(res);
}

export async function fetchAnkiExportDownload(
  jobId: string,
  request = fetchWithDeadline,
): Promise<AnkiExportDownload> {
  const res = await request(`/api/export/jobs/${jobId}/download`, { credentials: "include" });
  return readJson<AnkiExportDownload>(res);
}
