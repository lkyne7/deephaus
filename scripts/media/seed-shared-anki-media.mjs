// Add every image and audio file of an Anki package to the shared media pool,
// so imports of that deck (by anyone) point at one stored copy and upload
// nothing. Only seed decks that are already public: anyone who has a file can
// tell whether it is in the pool.
//
//   node scripts/media/seed-shared-anki-media.mjs <package.apkg> [--dry-run]
//
// Targets launch-staging by default. For production pass --production and set
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment.
// Safe to run again: files already in the pool are skipped.
// SEED_CONCURRENCY sets how many files upload at once (default 16); use fewer
// on a small database.
// Needs the dist builds of packages/shared, packages/apkg, packages/anki-import
// and apps/anki-worker.
import { createRequire } from 'node:module';
import { root, stagingEnv } from '../launch/env.mjs';
import { ApkgArchive } from '../../apps/anki-worker/dist/zip-reader.js';
import { maybeDecompress, parseMediaManifestBytes } from '../../packages/apkg/dist/media-manifest.js';
import { lookupAnkiMedia, recordAnkiMedia, sha256Hex, storeAnkiMediaFile } from '../../packages/anki-import/dist/index.js';
import { ankiMediaKey, ankiMediaKeyContentType, isStorableAnkiMedia, sharedAnkiMediaPath } from '../../packages/shared/dist/index.js';

const args = process.argv.slice(2);
const input = args.find((arg) => !arg.startsWith('--'));
const dryRun = args.includes('--dry-run');
const production = args.includes('--production');
const uploadsAtOnce = Math.max(1, Math.min(32, Number(process.env.SEED_CONCURRENCY) || 16));
if (!input) throw new Error('Usage: node scripts/media/seed-shared-anki-media.mjs <package.apkg> [--dry-run] [--production]');

let url, serviceKey;
if (production) {
  url = process.env.SUPABASE_URL;
  serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error('--production needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment.');
} else {
  const env = stagingEnv();
  url = env.NEXT_PUBLIC_SUPABASE_URL;
  serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
}
const require = createRequire(`${root}/apps/web/package.json`);
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
console.log(`Target: ${new URL(url).host}${dryRun ? ' (dry run)' : ''}`);

async function pool(items, limit, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

const started = Date.now();
const archive = await ApkgArchive.open(input);
try {
  const manifestBytes = archive.has('media') ? await archive.readRaw('media') : null;
  const entries = Object.entries(manifestBytes ? parseMediaManifestBytes(manifestBytes) : {});
  const read = async (index) => {
    const raw = await archive.readRaw(index);
    return raw ? maybeDecompress(raw) : null;
  };

  // 1. Hash every storable file.
  /** key -> { index, size } for one entry that has those bytes */
  const files = new Map();
  let unstorable = 0, missing = 0, done = 0, bytesTotal = 0;
  await pool(entries, 8, async ([index, filename]) => {
    const bytes = await read(index);
    if (!bytes) missing += 1;
    else if (!isStorableAnkiMedia(filename, bytes.length)) unstorable += 1;
    else {
      const key = ankiMediaKey(sha256Hex(bytes), filename);
      if (key && !files.has(key)) { files.set(key, { index, size: bytes.length }); bytesTotal += bytes.length; }
    }
    if (++done % 5000 === 0) console.log(`hashed ${done}/${entries.length}`);
  });
  console.log(`${entries.length} media entries: ${files.size} distinct storable files (${(bytesTotal / 1e9).toFixed(2)} GB), ${unstorable} of a type or size the bucket refuses, ${missing} not in the package`);

  // 2. Leave out what the pool already has.
  const known = await lookupAnkiMedia(supabase, null, [...files.keys()]);
  const todo = [...files.keys()].filter((key) => !known.has(key));
  console.log(`${known.size} already in the pool, ${todo.length} to add`);
  if (dryRun || todo.length === 0) process.exit(0);

  // 3. Upload and record.
  let stored = 0, rejected = 0, failed = 0, sent = 0;
  let unrecorded = [];
  let unrecordedFailures = 0;
  // A record that cannot be written (the database restarting, say) must not
  // stop the run: the files are stored, and the next run records them when
  // their upload answers "already exists".
  const flush = async () => {
    const batch = unrecorded;
    unrecorded = [];
    if (!batch.length) return;
    try {
      await recordAnkiMedia(supabase, null, batch);
    } catch (error) {
      unrecordedFailures += batch.length;
      console.log(`could not record ${batch.length} stored files: ${String(error?.message ?? error).slice(0, 120)}`);
    }
  };
  try {
    await pool(todo, uploadsAtOnce, async (key) => {
      const file = files.get(key);
      const bytes = await read(file.index);
      // An upload that keeps throwing (the service down) counts as failed; the next run retries it.
      const outcome = bytes
        ? await storeAnkiMediaFile(supabase, sharedAnkiMediaPath(key), bytes, ankiMediaKeyContentType(key)).catch(() => 'failed')
        : 'failed';
      if (outcome === 'stored') {
        stored += 1;
        sent += file.size;
        unrecorded.push({ key, size: file.size });
      } else if (outcome === 'rejected') rejected += 1;
      else failed += 1;
      // Counted before any wait, so no thousand is skipped.
      const n = stored + rejected + failed;
      if (n % 1000 === 0) console.log(`${n}/${todo.length} (${(sent / 1e9).toFixed(2)} GB) after ${Math.round((Date.now() - started) / 1000)} s`);
      if (unrecorded.length >= 500) await flush();
    });
  } finally {
    await flush();
  }
  console.log(`Added ${stored} files (${(sent / 1e9).toFixed(2)} GB) in ${Math.round((Date.now() - started) / 1000)} s; ${rejected} refused by the bucket, ${failed} failed, ${unrecordedFailures} stored but not recorded${failed || unrecordedFailures ? ' (run again to finish them)' : ''}`);
  process.exitCode = failed || unrecordedFailures ? 1 : 0;
} finally {
  archive.close();
}
