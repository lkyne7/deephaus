import JSZip from "jszip";
import type { Database, SqlValue } from "sql.js";
import { getSql } from "./sql.js";
import { MAX_CLOZE_DELETIONS, occlusionFromAnkiCloze, type OcclusionMode, type OcclusionRect } from "@deephaus/shared";
import { ankiFieldToText, extractMediaFilenames } from "./anki-html.js";
import { ankiCardToFsrs, type FsrsReviewFields } from "./anki-scheduling.js";
import { ankiRevlogToFsrsLogs, type AnkiRevlogRow, type FsrsReviewLogFields } from "./anki-revlog.js";
import {
  extractDeckConfigId,
  extractDeckPreset,
  scanProtoFields,
  type AnkiDeckPreset,
} from "./anki-protobuf.js";
import {
  AUDIO_EXT,
  isImageMediaFilename,
  isSupportedMediaFilename,
  maybeDecompress,
  parseMediaManifestBytes,
} from "./media-manifest.js";

export { isImageMediaFilename, isSupportedMediaFilename, maybeDecompress, parseMediaManifestBytes };

export interface ImportedReview {
  clozeOrd: number;
  fields: FsrsReviewFields;
}

/** Past grades for one review unit (a basic card, or one cloze deletion). */
export interface ImportedReviewHistory {
  clozeOrd: number;
  logs: FsrsReviewLogFields[];
}

/** The masks of an Anki Image Occlusion note, with its image still a package filename. */
export interface ImportedOcclusion {
  imageFilename: string;
  rects: OcclusionRect[];
  mode: OcclusionMode;
}

export interface ImportedCard {
  type: "basic" | "cloze" | "image-occlusion";
  /** For image occlusion: the Header field (the image itself is in `occlusion`). */
  front: string | null;
  /** For image occlusion: the Back Extra field. */
  back: string | null;
  clozeText: string | null;
  extra: string | null;
  /** Set only on image-occlusion cards. */
  occlusion?: ImportedOcclusion;
  /** Cloze cards from an AnKing-style note with its "One by one" field filled in. */
  oneByOne?: boolean;
  tags: string[];
  sortOrder: number;
  reviews: ImportedReview[];
  history: ImportedReviewHistory[];
  /**
   * The note's id in Anki, the same in every copy of a shared deck, so one
   * card can be recognised across the people who imported it.
   */
  ankiGuid?: string;
  /** The name of the note's Anki note type. */
  ankiNoteType?: string;
}

export interface ImportedDeck {
  ankiDeckId: string;
  name: string;
  preset?: AnkiDeckPreset;
  cards: ImportedCard[];
}

export interface ParsedApkg {
  decks: ImportedDeck[];
  /** filename -> raw bytes for bundled image and audio media (video excluded). */
  media: Map<string, Uint8Array>;
  stats: {
    deckCount: number;
    noteCount: number;
    cardCount: number;
    scheduledCount: number;
    suspendedCount: number;
    reviewLogCount: number;
    mediaCount: number;
    fsrsPresetCount: number;
    /** Image Occlusion notes imported as image-occlusion cards. */
    occlusionNoteCount: number;
    /** Image Occlusion notes left out for lack of an image or any usable shape. */
    occlusionNotesSkipped: number;
    /** Occlusion shapes left out because their group is above C99. */
    occlusionShapesSkipped: number;
    /** Cloze deletions numbered above c99, which are imported as text but make no study card. */
    clozeOrdinalsSkipped: number;
  };
}

export interface ParseApkgOptions {
  /**
   * Accepted FSRS preset length; presets of other lengths are rejected.
   * Defaults to FSRS-6's, the format Anki exports.
   */
  fsrsParamCount?: number;
  /**
   * When false, skip loading all media into memory (use with {@link readApkgMediaFile}
   * while importing large packages).
   */
  eagerMedia?: boolean;
  /** When false, skip reading the `revlog` review history. Defaults to true. */
  includeHistory?: boolean;
}

export type ApkgZipInput = Uint8Array | NodeJS.ReadableStream;

const CLOZE_MARKER = /\{\{c\d+::/;
const OCCLUSION_SHAPE = /\{\{c(\d+)::image-occlusion:(?:rect|ellipse|polygon)\b/g;
/** The highest cloze group a card can study (review RPCs reject higher ords). */
const MAX_IMPORT_CLOZE_ORD = MAX_CLOZE_DELETIONS;
/** Anki's `StockNotetype.OriginalStockKind.IMAGE_OCCLUSION`. */
const STOCK_KIND_IMAGE_OCCLUSION = 6;
/**
 * The AnKing note types' "One by one" field: filled in (any value, often a list
 * of cloze numbers), its cloze cards reveal their blanks one at a time. We keep
 * it as a per-card switch rather than per number.
 */
function oneByOneFieldIndex(notetype: { fieldNames: string[] } | undefined): number {
  if (!notetype) return -1;
  return notetype.fieldNames.findIndex(
    (name) => name.trim().toLowerCase().replace(/[\s_-]+/g, " ") === "one by one",
  );
}

/** Field number of `original_stock_kind` in Anki's `Notetype.Config`. */
const NOTETYPE_CONFIG_STOCK_KIND_FIELD = 9;
/** Anki's stock Image Occlusion fields, in their default order. */
const IO_FIELDS = ["Occlusion", "Image", "Header", "Back Extra", "Comments"] as const;
const FIELD_SEPARATOR = "\u001f";

function tableExists(db: Database, name: string): boolean {
  const res = db.exec(
    `select 1 from sqlite_master where type='table' and name='${name}' limit 1`,
  );
  return res.length > 0 && res[0].values.length > 0;
}

function queryRows(db: Database, sql: string): Array<Record<string, SqlValue>> {
  let result;
  try {
    result = db.exec(sql);
  } catch {
    return [];
  }
  if (result.length === 0) return [];
  const { columns, values } = result[0];
  return values.map((row) => {
    const obj: Record<string, SqlValue> = {};
    columns.forEach((col, i) => {
      obj[col] = row[i];
    });
    return obj;
  });
}

function asString(value: SqlValue | undefined): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function asNumber(value: SqlValue | undefined): number {
  return typeof value === "number" ? value : Number(value ?? 0) || 0;
}

function asBytes(value: SqlValue | undefined): Uint8Array | null {
  return value instanceof Uint8Array ? value : null;
}

/** Locate and decompress the SQLite collection inside the .apkg archive. */
async function loadCollection(zip: JSZip): Promise<Uint8Array> {
  // Prefer the newest format, fall back to older ones.
  const candidates = ["collection.anki21b", "collection.anki21", "collection.anki2"];
  for (const name of candidates) {
    const file = zip.file(name);
    if (file) {
      const bytes = await file.async("uint8array");
      return maybeDecompress(bytes);
    }
  }
  throw new Error("No Anki collection found in package (expected collection.anki2/anki21).");
}

interface DeckMeta {
  name: string;
  configId?: number;
}

/**
 * A deck name as Anki shows it. Newer collections store a subdeck as
 * `Parent\u001fChild`; Anki displays, and older collections store,
 * `Parent::Child`.
 */
export function ankiDeckName(stored: string): string {
  return stored
    .split(FIELD_SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean)
    .join("::");
}

function readDecks(db: Database, newSchema: boolean, col: Record<string, SqlValue>): Map<string, DeckMeta> {
  const decks = new Map<string, DeckMeta>();
  if (newSchema) {
    for (const row of queryRows(db, "select id, name, kind from decks")) {
      const kind = asBytes(row.kind);
      decks.set(asString(row.id), {
        name: ankiDeckName(asString(row.name)),
        configId: kind ? extractDeckConfigId(kind) : undefined,
      });
    }
    return decks;
  }
  // Legacy: decks live as JSON on the col row.
  try {
    const json = JSON.parse(asString(col.decks)) as Record<string, { name?: string; conf?: number }>;
    for (const [id, deck] of Object.entries(json)) {
      decks.set(id, { name: deck.name ?? "Imported deck", configId: deck.conf });
    }
  } catch {
    // ignore
  }
  return decks;
}

function readPresets(
  db: Database,
  newSchema: boolean,
  fsrsParamCount: number | undefined,
): Map<number, AnkiDeckPreset> {
  const presets = new Map<number, AnkiDeckPreset>();
  if (!newSchema || !tableExists(db, "deck_config")) return presets;
  for (const row of queryRows(db, "select id, config from deck_config")) {
    const config = asBytes(row.config);
    if (!config) continue;
    const preset = extractDeckPreset(config, fsrsParamCount);
    if (preset.fsrsParams || preset.desiredRetention != null) {
      presets.set(asNumber(row.id), preset);
    }
  }
  return presets;
}

function parseTags(raw: string): string[] {
  return raw
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Anki tags use `::` for hierarchy; keep the full path but trim whitespace. */
function normalizeTag(tag: string): string {
  return tag.replace(/\u001f/g, "").trim();
}

interface NoteRow {
  guid: string;
  mid: string;
  fields: string[];
  tags: string[];
}

/** What the importer needs to know about a note type. */
interface NotetypeMeta {
  /** Anki's original stock kind (6 = Image Occlusion), when recorded. */
  stockKind?: number;
  /** Field names in field order. */
  fieldNames: string[];
  name?: string;
}

function readNotetypes(db: Database, newSchema: boolean, col: Record<string, SqlValue>): Map<string, NotetypeMeta> {
  const types = new Map<string, NotetypeMeta>();
  if (newSchema && tableExists(db, "notetypes")) {
    for (const row of queryRows(db, "select id, name, config from notetypes")) {
      const config = asBytes(row.config);
      const stock = config
        ? scanProtoFields(config).find((f) => f.field === NOTETYPE_CONFIG_STOCK_KIND_FIELD && f.wire === 0)
        : undefined;
      types.set(asString(row.id), { stockKind: stock?.value, fieldNames: [], name: asString(row.name) });
    }
    for (const row of queryRows(db, "select ntid, ord, name from fields order by ntid, ord")) {
      types.get(asString(row.ntid))?.fieldNames.push(asString(row.name));
    }
    return types;
  }
  // Legacy: note types live as JSON on the col row.
  try {
    const json = JSON.parse(asString(col.models)) as Record<
      string,
      { name?: string; originalStockKind?: number; flds?: Array<{ name?: string; ord?: number }> }
    >;
    for (const [id, model] of Object.entries(json)) {
      const fieldNames = [...(model.flds ?? [])]
        .sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0))
        .map((f) => f.name ?? "");
      types.set(id, { stockKind: model.originalStockKind, fieldNames, name: model.name });
    }
  } catch {
    // ignore
  }
  return types;
}

function readNotes(db: Database): Map<string, NoteRow> {
  const notes = new Map<string, NoteRow>();
  for (const row of queryRows(db, "select id, guid, mid, flds, tags from notes")) {
    notes.set(asString(row.id), {
      guid: asString(row.guid),
      mid: asString(row.mid),
      fields: asString(row.flds).split(FIELD_SEPARATOR),
      tags: parseTags(asString(row.tags)).map(normalizeTag).filter(Boolean),
    });
  }
  return notes;
}

interface CardRow {
  nid: string;
  did: string;
  ord: number;
  type: number;
  queue: number;
  due: number;
  ivl: number;
  factor: number;
  reps: number;
  lapses: number;
  data: string | null;
  id: number;
}

function readCards(db: Database): CardRow[] {
  return queryRows(
    db,
    "select id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, data from cards",
  ).map((row) => ({
    id: asNumber(row.id),
    nid: asString(row.nid),
    did: asString(row.did),
    ord: asNumber(row.ord),
    type: asNumber(row.type),
    queue: asNumber(row.queue),
    due: asNumber(row.due),
    ivl: asNumber(row.ivl),
    factor: asNumber(row.factor),
    reps: asNumber(row.reps),
    lapses: asNumber(row.lapses),
    data: row.data == null ? null : asString(row.data),
  }));
}

/**
 * A note's place in Anki's line of new cards, which a person can rearrange
 * there (Reposition) and which need not follow the order cards were made in.
 * A new card keeps it in `due`; newer versions leave a studied card's old one
 * in its data as `pos`. Null when Anki no longer knows it.
 */
function ankiPosition(cards: CardRow[]): number | null {
  const known: number[] = [];
  for (const card of cards) {
    if (card.type === 0) {
      known.push(card.due);
      continue;
    }
    try {
      const original = card.data ? (JSON.parse(card.data) as { pos?: unknown } | null)?.pos : undefined;
      if (typeof original === "number") known.push(original);
    } catch {
      // Older collections keep other text here.
    }
  }
  return known.length > 0 ? known.reduce((a, b) => Math.min(a, b)) : null;
}

/**
 * The order cards were made in, with the cards Anki has a position for put in
 * that order among themselves. The others were studied already, so they only
 * need to stay where they were.
 */
function inAnkiOrder(cards: ImportedCard[], positions: Map<ImportedCard, number | null>): ImportedCard[] {
  const made = [...cards].sort((a, b) => a.sortOrder - b.sortOrder);
  const placed = made
    .filter((card) => positions.get(card) != null)
    .sort((a, b) => positions.get(a)! - positions.get(b)!);
  let next = 0;
  return made.map((card) => (positions.get(card) != null ? placed[next++]! : card));
}

/** Review history grouped by Anki card id. Empty when the table is missing. */
function readRevlog(db: Database): Map<number, AnkiRevlogRow[]> {
  const byCard = new Map<number, AnkiRevlogRow[]>();
  if (!tableExists(db, "revlog")) return byCard;
  for (const row of queryRows(db, "select id, cid, ease, ivl, lastIvl, type, time from revlog")) {
    const cid = asNumber(row.cid);
    const entry: AnkiRevlogRow = {
      id: asNumber(row.id),
      ease: asNumber(row.ease),
      ivl: asNumber(row.ivl),
      lastIvl: asNumber(row.lastIvl),
      type: asNumber(row.type),
      time: asNumber(row.time),
    };
    const list = byCard.get(cid);
    if (list) list.push(entry);
    else byCard.set(cid, [entry]);
  }
  return byCard;
}

/**
 * Build an index -> filename map from the package's `media` manifest, handling
 * both the legacy JSON format and the modern protobuf `MediaEntries` format.
 */
async function readMediaManifest(mapFile: JSZip.JSZipObject): Promise<Record<string, string>> {
  return parseMediaManifestBytes(await mapFile.async("uint8array"));
}

async function readMedia(zip: JSZip): Promise<Map<string, Uint8Array>> {
  const media = new Map<string, Uint8Array>();
  const mapFile = zip.file("media");
  if (!mapFile) return media;

  const manifest = await readMediaManifest(mapFile);

  for (const [index, filename] of Object.entries(manifest)) {
    if (!isSupportedMediaFilename(filename)) continue;
    const entry = zip.file(index);
    if (!entry) continue;
    const bytes = maybeDecompress(await entry.async("uint8array"));
    media.set(filename, bytes);
  }
  return media;
}

/** Read one image from an opened .apkg zip (for lazy imports of large decks). */
export async function readApkgMediaFile(
  zip: JSZip,
  filename: string,
): Promise<Uint8Array | null> {
  if (!isSupportedMediaFilename(filename)) return null;
  const mapFile = zip.file("media");
  if (!mapFile) return null;

  const manifest = await readMediaManifest(mapFile);
  const index = Object.entries(manifest).find(([, name]) => name === filename)?.[0];
  if (index == null) return null;

  const entry = zip.file(index);
  if (!entry) return null;
  return maybeDecompress(await entry.async("uint8array"));
}

export async function parseApkg(
  input: ApkgZipInput,
  options: ParseApkgOptions = {},
): Promise<ParsedApkg> {
  const zip = await JSZip.loadAsync(input);
  return parseApkgFromZip(zip, options);
}

export async function parseApkgFromZip(
  zip: JSZip,
  options: ParseApkgOptions = {},
): Promise<ParsedApkg> {
  const collectionBytes = await loadCollection(zip);
  const { decks, stats } = await parseApkgCollectionBytes(collectionBytes, options);
  const media = options.eagerMedia === false ? new Map<string, Uint8Array>() : await readMedia(zip);
  return { decks, media, stats: { ...stats, mediaCount: media.size } };
}

/**
 * One Anki card's schedule and graded history. When history exists, its last
 * grade replaces the last-review time estimated from due date and interval.
 */
function scheduleAndHistory(
  card: CardRow,
  crtSeconds: number,
  now: Date,
  revlog: Map<number, AnkiRevlogRow[]>,
): { fields: FsrsReviewFields | null; logs: FsrsReviewLogFields[] } {
  const fields = ankiCardToFsrs(card, crtSeconds, now);
  const logs = ankiRevlogToFsrsLogs(revlog.get(card.id) ?? [], now);
  const last = logs[logs.length - 1];
  if (fields && fields.state !== 0 && last) {
    fields.last_review = last.review;
    fields.elapsed_days = last.elapsed_days;
  }
  return { fields, logs };
}

interface OcclusionNote {
  occlusion: ImportedOcclusion | null;
  header: string;
  backExtra: string;
  /** Shapes in groups above C99, which DeepHaus cannot store. */
  skippedShapes: number;
}

function hasOcclusionShapes(raw: string): boolean {
  return /\{\{c\d+::image-occlusion:/.test(raw);
}

/**
 * Read a note as an Anki Image Occlusion note: one whose note type has Anki's
 * image-occlusion stock kind, or whose Occlusion field holds
 * `{{cN::image-occlusion:…}}` shapes. Returns null for any other note.
 * `occlusion` is null when the note has no image or no usable shapes.
 */
function readOcclusionNote(note: NoteRow, notetype: NotetypeMeta | undefined): OcclusionNote | null {
  const names = (notetype?.fieldNames ?? []).map((n) => n.trim().toLowerCase());
  const fieldIndex = (name: (typeof IO_FIELDS)[number]) => {
    const i = names.indexOf(name.toLowerCase());
    return i >= 0 ? i : IO_FIELDS.indexOf(name);
  };

  let occlusionIndex = fieldIndex("Occlusion");
  if (!hasOcclusionShapes(note.fields[occlusionIndex] ?? "")) {
    occlusionIndex = note.fields.findIndex(hasOcclusionShapes);
  }
  const isStock = notetype?.stockKind === STOCK_KIND_IMAGE_OCCLUSION;
  if (occlusionIndex < 0 && !isStock) return null;

  const text = (index: number) => (index === occlusionIndex ? "" : ankiFieldToText(note.fields[index] ?? ""));
  const header = text(fieldIndex("Header"));
  const backExtra = text(fieldIndex("Back Extra"));
  if (occlusionIndex < 0) return { occlusion: null, header, backExtra, skippedShapes: 0 };

  const raw = note.fields[occlusionIndex] ?? "";
  const skippedShapes = [...raw.matchAll(OCCLUSION_SHAPE)].filter(
    (m) => Number(m[1]) > MAX_IMPORT_CLOZE_ORD,
  ).length;
  const { rects, mode } = occlusionFromAnkiCloze(raw);

  // The Image field, or failing that the first image in any other field.
  const imageIndex = fieldIndex("Image");
  const isImage = (name: string) => !AUDIO_EXT.test(name);
  const imageFilename =
    extractMediaFilenames(text(imageIndex)).find(isImage) ??
    extractMediaFilenames(...note.fields.map((_, i) => (i === imageIndex ? "" : text(i)))).find(isImage);

  const occlusion = imageFilename && rects.length > 0 ? { imageFilename, rects, mode } : null;
  return { occlusion, header, backExtra, skippedShapes };
}

/** Decks + stats produced from a decompressed `collection.anki2*` SQLite blob. */
export type ParsedCollection = {
  decks: ImportedDeck[];
  stats: Omit<ParsedApkg["stats"], "mediaCount">;
};

/**
 * Parse the cards/decks/presets out of a decompressed SQLite collection blob.
 * Media is handled separately so large packages can stream it lazily without
 * ever loading the whole archive into memory.
 */
export async function parseApkgCollectionBytes(
  collectionBytes: Uint8Array,
  options: ParseApkgOptions = {},
): Promise<ParsedCollection> {
  const SQL = await getSql();
  const db = new SQL.Database(collectionBytes);

  try {
    const colRows = queryRows(db, "select crt, decks, models, dconf, conf from col limit 1");
    const col = colRows[0] ?? {};
    const crtSeconds = asNumber(col.crt) || Math.floor(Date.now() / 1000);

    const newSchema = tableExists(db, "decks");
    const deckMeta = readDecks(db, newSchema, col);
    const presets = readPresets(db, newSchema, options.fsrsParamCount);
    const notes = readNotes(db);
    const notetypes = readNotetypes(db, newSchema, col);
    const cards = readCards(db);
    const revlog = options.includeHistory === false ? new Map<number, AnkiRevlogRow[]>() : readRevlog(db);

    const now = new Date();

    // Group cards by note so cloze notes collapse into a single DeepHaus card.
    const cardsByNote = new Map<string, CardRow[]>();
    for (const card of cards) {
      const list = cardsByNote.get(card.nid);
      if (list) list.push(card);
      else cardsByNote.set(card.nid, [card]);
    }

    const deckCards = new Map<string, ImportedCard[]>();
    let noteCount = 0;
    let cardCount = 0;
    let scheduledCount = 0;
    let suspendedCount = 0;
    let reviewLogCount = 0;
    let occlusionNoteCount = 0;
    let occlusionShapesSkipped = 0;
    let occlusionNotesSkipped = 0;
    let clozeOrdinalsSkipped = 0;

    const positions = new Map<ImportedCard, number | null>();
    const pushCard = (deckId: string, card: ImportedCard, note: NoteRow, rows: CardRow[]) => {
      positions.set(card, ankiPosition(rows));
      if (note.guid) card.ankiGuid = note.guid;
      const noteType = notetypes.get(note.mid)?.name?.trim();
      if (noteType) card.ankiNoteType = noteType;
      const list = deckCards.get(deckId);
      if (list) list.push(card);
      else deckCards.set(deckId, [card]);
    };

    for (const [nid, noteCardRows] of cardsByNote) {
      const note = notes.get(nid);
      if (!note) continue;
      noteCount += 1;
      const sorted = [...noteCardRows].sort((a, b) => a.ord - b.ord || a.id - b.id);

      // Anki Image Occlusion notes become image-occlusion cards, one study
      // card per group like a cloze (Anki card ord N is group N + 1).
      const io = readOcclusionNote(note, notetypes.get(note.mid));
      if (io) {
        occlusionShapesSkipped += io.skippedShapes;
        if (!io.occlusion) {
          occlusionNotesSkipped += 1;
          continue;
        }
        const groups = new Set(io.occlusion.rects.map((r) => r.ord));
        const reviews: ImportedReview[] = [];
        const history: ImportedReviewHistory[] = [];
        const seenOrd = new Set<number>();
        for (const c of sorted) {
          const clozeOrd = c.ord + 1;
          if (!groups.has(clozeOrd) || seenOrd.has(clozeOrd)) continue;
          seenOrd.add(clozeOrd);
          const { fields, logs } = scheduleAndHistory(c, crtSeconds, now, revlog);
          if (fields) {
            reviews.push({ clozeOrd, fields });
            scheduledCount += 1;
            if (fields.suspended) suspendedCount += 1;
          }
          if (logs.length > 0) {
            history.push({ clozeOrd, logs });
            reviewLogCount += logs.length;
          }
        }

        pushCard(sorted[0].did, {
          type: "image-occlusion",
          front: io.header || null,
          back: io.backExtra || null,
          clozeText: null,
          extra: null,
          occlusion: io.occlusion,
          tags: note.tags,
          sortOrder: sorted[0].id,
          reviews,
          history,
        }, note, sorted);
        cardCount += 1;
        occlusionNoteCount += 1;
        continue;
      }

      // Down-convert every field once (HTML -> text, images preserved, cloze
      // markers survive). Detect cloze on the converted text so any note type
      // with `{{cN::}}` becomes a cloze card and everything else a basic card.
      const fieldTexts = note.fields.map((f) => ankiFieldToText(f));
      const clozeIndexes: number[] = [];
      fieldTexts.forEach((text, i) => {
        if (CLOZE_MARKER.test(text)) clozeIndexes.push(i);
      });

      if (clozeIndexes.length > 0) {
        // Cloze field(s) -> cloze text (front); every other field -> extra (back).
        const clozeText = clozeIndexes
          .map((i) => fieldTexts[i])
          .filter(Boolean)
          .join("\n\n");
        if (!clozeText) continue;
        // AnKing's "One by one" field is a switch, not text to show with the answer.
        const oneByOneIndex = oneByOneFieldIndex(notetypes.get(note.mid));
        const oneByOne = oneByOneIndex >= 0 && Boolean(fieldTexts[oneByOneIndex]?.trim());
        const extra = fieldTexts
          .filter((text, i) => text && !clozeIndexes.includes(i) && i !== oneByOneIndex)
          .join("\n\n");

        const reviews: ImportedReview[] = [];
        const history: ImportedReviewHistory[] = [];
        const seenOrd = new Set<number>();
        for (const c of sorted) {
          const clozeOrd = c.ord + 1;
          if (seenOrd.has(clozeOrd)) continue;
          seenOrd.add(clozeOrd);
          // A review row above the cloze limit could be queued but never graded.
          if (clozeOrd > MAX_IMPORT_CLOZE_ORD) {
            clozeOrdinalsSkipped += 1;
            continue;
          }
          const { fields, logs } = scheduleAndHistory(c, crtSeconds, now, revlog);
          if (fields) {
            reviews.push({ clozeOrd, fields });
            scheduledCount += 1;
            if (fields.suspended) suspendedCount += 1;
          }
          if (logs.length > 0) {
            history.push({ clozeOrd, logs });
            reviewLogCount += logs.length;
          }
        }

        pushCard(sorted[0].did, {
          type: "cloze",
          front: null,
          back: null,
          clozeText,
          extra: extra || null,
          ...(oneByOne ? { oneByOne: true } : {}),
          tags: note.tags,
          sortOrder: sorted[0].id,
          reviews,
          history,
        }, note, sorted);
        cardCount += 1;
      } else {
        // Basic: first non-empty field -> front, every other one -> back. A
        // basic card shows only its back as the answer, so a third field kept
        // apart from it would never be seen.
        // Collapse multi-template notes into one card, keeping the primary
        // card's schedule (DeepHaus has no reversed-card concept).
        const nonEmpty = fieldTexts.filter(Boolean);
        const front = nonEmpty[0] ?? "";
        if (!front) continue;
        const back = nonEmpty.slice(1).join("\n\n");

        const primary = sorted[0];
        const { fields, logs } = scheduleAndHistory(primary, crtSeconds, now, revlog);
        const reviews: ImportedReview[] = [];
        if (fields) {
          reviews.push({ clozeOrd: 0, fields });
          scheduledCount += 1;
          if (fields.suspended) suspendedCount += 1;
        }
        const history: ImportedReviewHistory[] = logs.length > 0 ? [{ clozeOrd: 0, logs }] : [];
        reviewLogCount += logs.length;

        pushCard(primary.did, {
          type: "basic",
          front,
          back: back || null,
          clozeText: null,
          extra: null,
          tags: note.tags,
          sortOrder: primary.id,
          reviews,
          history,
        }, note, [primary]);
        cardCount += 1;
      }
    }

    // Pick a fallback preset (the first deck_config carrying FSRS weights) for
    // decks we couldn't map precisely.
    const fallbackPreset = [...presets.values()].find((p) => p.fsrsParams) ?? undefined;

    const decks: ImportedDeck[] = [];
    let fsrsPresetCount = 0;
    for (const [deckId, unordered] of deckCards) {
      if (unordered.length === 0) continue;
      const importedCards = inAnkiOrder(unordered, positions);
      importedCards.forEach((card, index) => {
        card.sortOrder = index;
      });

      const meta = deckMeta.get(deckId);
      const preset =
        (meta?.configId != null ? presets.get(meta.configId) : undefined) ?? fallbackPreset;
      if (preset?.fsrsParams) fsrsPresetCount += 1;

      decks.push({
        ankiDeckId: deckId,
        name: meta?.name?.trim() || "Imported deck",
        preset,
        cards: importedCards,
      });
    }

    decks.sort((a, b) => a.name.localeCompare(b.name));

    return {
      decks,
      stats: {
        deckCount: decks.length,
        noteCount,
        cardCount,
        scheduledCount,
        suspendedCount,
        reviewLogCount,
        fsrsPresetCount,
        occlusionNoteCount,
        occlusionNotesSkipped,
        occlusionShapesSkipped,
        clozeOrdinalsSkipped,
      },
    };
  } finally {
    db.close();
  }
}
