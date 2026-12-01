import type { SupabaseClient } from "@supabase/supabase-js";
import { parseApkgCollectionBytes, type ParsedApkg } from "@deephaus/apkg";
import { importAnkiPackage } from "@deephaus/anki-import";
import {
  ApkgArchive,
  createArchiveMediaReader,
  loadCollectionBytes,
} from "./zip-reader.js";
import { downloadToTempFile, removeStorageObject } from "./storage.js";
import { updateJob, type AnkiImportJobRow } from "./jobs.js";

/**
 * Stream a stored package to disk, parse the collection, import cards, review
 * history and referenced media, and write progress/result back to the job.
 * Media never accumulates in memory: only the SQLite collection, its parsed
 * cards and history, and the few media files uploading at once are held.
 */
export async function processJob(
  supabase: SupabaseClient,
  job: AnkiImportJobRow,
): Promise<void> {
  // Job rows are client-writable, and this worker reads storage with the
  // service role, so only a package under the job owner's own folder is read.
  if (!job.storage_path.startsWith(`${job.user_id}/`) || job.storage_path.includes("..")) {
    throw new Error("Invalid import path.");
  }
  await updateJob(supabase, job.id, { phase: "downloading", progress: 3 });
  const { path, cleanup } = await downloadToTempFile(supabase, job.storage_path);

  let archive: ApkgArchive | undefined;
  try {
    await updateJob(supabase, job.id, { phase: "parsing", progress: 6 });
    archive = await ApkgArchive.open(path);

    const collectionBytes = await loadCollectionBytes(archive);
    const parsedCollection = await parseApkgCollectionBytes(collectionBytes, {
      includeHistory: job.scheduling,
    });
    if (parsedCollection.decks.length === 0 || parsedCollection.stats.cardCount === 0) {
      throw new Error("No importable cards were found in this package.");
    }

    const mediaReader = await createArchiveMediaReader(archive);

    const parsed: ParsedApkg = {
      decks: parsedCollection.decks,
      media: new Map<string, Uint8Array>(),
      stats: { ...parsedCollection.stats, mediaCount: 0 },
    };

    const result = await importAnkiPackage(supabase, job.user_id, parsed, {
      deckNameOverride: job.deck_name_override ?? undefined,
      importScheduling: job.scheduling,
      mediaReader,
      mediaUploadConcurrency: Number(process.env.ANKI_MEDIA_UPLOAD_CONCURRENCY) || undefined,
      onProgress: (progress, phase) => updateJob(supabase, job.id, { progress, phase }),
    });

    await updateJob(supabase, job.id, {
      status: "ready",
      phase: "done",
      progress: 100,
      result,
    });
    await removeStorageObject(supabase, job.storage_path);
  } finally {
    archive?.close();
    await cleanup();
  }
}
