import { writeFile } from "node:fs/promises";
import { Deck, Model, Note, Package } from "ankipack";
import JSZip from "jszip";
import type { GeneratedCard } from "@deephaus/shared";
import { applyExportProgress, type ExportCardProgress } from "./anki-export-progress.js";
import { markdownToAnkiHtml } from "./anki-markdown.js";
import { prepareCardsForApkgExport, type MediaFetcher } from "./media.js";
import { getSql } from "./sql.js";
import {
  imageOcclusionExportCard,
  imageOcclusionModel,
  isImageOcclusionExportCard,
  imageOcclusionNoteFields,
  type ImageOcclusionExportCard,
} from "./image-occlusion.js";
import { oneByOneClozeModel } from "./one-by-one-cloze.js";

export type { MediaFetcher };

/**
 * A card bound for an .apkg: basic, cloze, or an Anki Image Occlusion note.
 * `guid` is the Anki note's identity: the same for every export of the card,
 * so importing a later export into Anki updates the note instead of adding a copy.
 */
export type ExportCard = (GeneratedCard | ImageOcclusionExportCard) & { guid?: string };

/**
 * Fixed note type ids, like the Image Occlusion one, so every export uses the
 * same Basic and Cloze in Anki. A note's GUID only matches a later export's
 * when its note type does too.
 */
export const BASIC_MODEL_ID = 1_732_000_000_001;
export const CLOZE_MODEL_ID = 1_732_000_000_002;

/** Shown on an exported basic card whose front is empty, since Anki makes no card without one. */
export const EMPTY_FRONT_PLACEHOLDER = "(No front)";

/** The Anki note GUID for a Dekki card: stable across exports, unique per card. */
export function ankiGuidForCard(cardId: string): string {
  return `dekki:${cardId}`;
}

function withId(model: Model, id: number): Model {
  return new Model({ ...model, id });
}

export interface ExportDeckOptions {
  deckName: string;
  cards: ExportCard[];
  /** Scheduling and history per card, parallel to `cards`. Omitted cards export as new. */
  progress?: Array<ExportCardProgress | undefined>;
  description?: string;
  fetchMedia?: MediaFetcher;
}

export interface ExportResult {
  bytes: Uint8Array;
  cardCount: number;
  skipped: number;
  mediaBundled: number;
  mediaSkipped: number;
  scheduledExported: number;
  suspendedExported: number;
  reviewLogsExported: number;
}

type Models = { basic: Model; cloze: Model; oneByOneCloze: () => Model; imageOcclusion: () => Model };

function addCardToDeck(deck: Deck, models: Models, card: ExportCard) {
  const basicModel = models.basic;
  const clozeModel = models.cloze;
  // Card text is Markdown and an Anki field is HTML, so each text field is converted.
  if (isImageOcclusionExportCard(card)) {
    const fields = imageOcclusionNoteFields(card);
    if (!fields) return false;
    // Header and Back Extra; the masks and the image are already in Anki's form.
    fields[2] = markdownToAnkiHtml(fields[2]);
    fields[3] = markdownToAnkiHtml(fields[3]);
    deck.addNote(new Note({ model: models.imageOcclusion(), fields, tags: card.tags ?? [], guid: card.guid }));
    return true;
  }
  if (card.type === "basic") {
    const front = card.front?.trim();
    const back = card.back?.trim();
    if (!front && !back) return false;

    // Anki makes no card from a note without a front, which would drop the
    // card and its history, so an empty front gets a placeholder.
    deck.addNote(
      new Note({
        model: basicModel,
        fields: [front ? markdownToAnkiHtml(front) : EMPTY_FRONT_PLACEHOLDER, back ? markdownToAnkiHtml(back) : ""],
        tags: card.tags ?? [],
        guid: card.guid,
      }),
    );
    return true;
  }

  // Any numbered deletion makes a card: the editor writes up to c7 and Anki
  // imports bring up to c9, well past the three a generated card is held to.
  const clozeText = card.clozeText?.trim();
  if (!clozeText || !/\{\{c\d+::/.test(clozeText)) return false;

  // One-by-one cards get their own note type, whose "One by one" field turns on
  // the front side's step-by-step reveal; every other cloze stays Anki's stock Cloze.
  const fields = [markdownToAnkiHtml(clozeText), markdownToAnkiHtml(card.extra)];
  deck.addNote(
    card.oneByOne === true
      ? new Note({ model: models.oneByOneCloze(), fields: [...fields, "y"], tags: card.tags ?? [], guid: card.guid })
      : new Note({ model: clozeModel, fields, tags: card.tags ?? [], guid: card.guid }),
  );
  return true;
}

async function assemblePackage(options: ExportDeckOptions) {
  const { cards, media, mediaBundled, mediaSkipped } = await prepareCardsForApkgExport(
    options.cards,
    options.fetchMedia,
  );

  let ioModel: Model | undefined;
  let oneByOneModel: Model | undefined;
  const models: Models = {
    basic: withId(Model.basic(), BASIC_MODEL_ID),
    cloze: withId(Model.cloze(), CLOZE_MODEL_ID),
    oneByOneCloze: () => (oneByOneModel ??= oneByOneClozeModel()),
    imageOcclusion: () => (ioModel ??= imageOcclusionModel()),
  };
  const deck = new Deck({
    name: options.deckName,
    description: options.description ?? "Generated by Dekki",
  });

  let cardCount = 0;
  let skipped = 0;
  // Progress for each note actually added, in insertion order.
  const addedProgress: Array<ExportCardProgress | undefined> = [];

  cards.forEach((card, i) => {
    if (addCardToDeck(deck, models, card)) {
      cardCount += 1;
      addedProgress.push(options.progress?.[i]);
    } else {
      skipped += 1;
    }
  });

  const pkg = new Package();
  pkg.addDeck(deck);
  for (const file of media) {
    pkg.addMedia(file.filename, file.data);
  }

  return { pkg, cardCount, skipped, mediaBundled, mediaSkipped, addedProgress };
}

export interface CollectionOptions {
  deckName: string;
  /** Cards whose media references already point at package filenames. */
  cards: ExportCard[];
  /** Scheduling and history per card, parallel to `cards`. Omitted cards export as new. */
  progress?: Array<ExportCardProgress | undefined>;
  description?: string;
}

export interface CollectionResult {
  /** The `collection.anki2` SQLite file with schedules and history applied. */
  collectionBytes: Uint8Array;
  cardCount: number;
  skipped: number;
  scheduledExported: number;
  suspendedExported: number;
  reviewLogsExported: number;
}

/**
 * Build just the collection database for a deck. Media is the caller's job, so
 * a streaming exporter can write images straight into its own zip.
 */
export async function buildCollection(options: CollectionOptions): Promise<CollectionResult> {
  const SQL = await getSql();
  const { pkg, cardCount, skipped, addedProgress } = await assemblePackage({
    ...options,
    fetchMedia: undefined,
  });
  // ankipack only emits a whole package; its collection is small, so unzip it.
  const zip = await JSZip.loadAsync(await pkg.toUint8Array(SQL));
  const collection = zip.file("collection.anki2");
  if (!collection) throw new Error("Exported package is missing collection.anki2");
  let collectionBytes = await collection.async("uint8array");
  const counts = { scheduled: 0, suspended: 0, reviewLogs: 0 };

  if (addedProgress.some((p) => p && (p.reviews.length > 0 || p.logs.length > 0))) {
    // ankipack writes every card as new; patch schedules and history into its collection.
    const db = new SQL.Database(collectionBytes);
    try {
      Object.assign(counts, applyExportProgress(db, addedProgress));
      collectionBytes = db.export();
    } finally {
      db.close();
    }
  }

  return {
    collectionBytes,
    cardCount,
    skipped,
    scheduledExported: counts.scheduled,
    suspendedExported: counts.suspended,
    reviewLogsExported: counts.reviewLogs,
  };
}

export async function buildApkg(options: ExportDeckOptions): Promise<ExportResult> {
  const SQL = await getSql();
  const { pkg, cardCount, skipped, mediaBundled, mediaSkipped, addedProgress } =
    await assemblePackage(options);
  let bytes = await pkg.toUint8Array(SQL);
  const counts = { scheduled: 0, suspended: 0, reviewLogs: 0 };

  if (addedProgress.some((p) => p && (p.reviews.length > 0 || p.logs.length > 0))) {
    // ankipack writes every card as new; patch schedules and history into its collection.
    const zip = await JSZip.loadAsync(bytes);
    const collection = zip.file("collection.anki2");
    if (!collection) throw new Error("Exported package is missing collection.anki2");
    const db = new SQL.Database(await collection.async("uint8array"));
    try {
      Object.assign(counts, applyExportProgress(db, addedProgress));
      zip.file("collection.anki2", db.export());
    } finally {
      db.close();
    }
    bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  }

  return {
    bytes,
    cardCount,
    skipped,
    mediaBundled,
    mediaSkipped,
    scheduledExported: counts.scheduled,
    suspendedExported: counts.suspended,
    reviewLogsExported: counts.reviewLogs,
  };
}

export async function writeApkgToFile(
  outputPath: string,
  options: ExportDeckOptions,
): Promise<ExportResult> {
  const result = await buildApkg(options);
  await writeFile(outputPath, result.bytes);
  return result;
}

export function draftCardsToGenerated(
  cards: Array<{
    /** The Dekki card id, which becomes the Anki note's GUID. */
    id?: string;
    type: "basic" | "cloze" | "image-occlusion";
    front: string | null;
    back: string | null;
    cloze_text: string | null;
    extra: string | null;
    occlusion_data?: unknown;
    /** Cloze cards: reveal the asked blanks one at a time. */
    one_by_one?: boolean | null;
    tags: string[];
  }>,
): ExportCard[] {
  return cards.map((card): ExportCard => {
    const exported = toExportCard(card);
    return card.id ? { ...exported, guid: ankiGuidForCard(card.id) } : exported;
  });
}

function toExportCard(card: Parameters<typeof draftCardsToGenerated>[0][number]): ExportCard {
  return card.type === "image-occlusion"
      ? imageOcclusionExportCard({ ...card, occlusion_data: card.occlusion_data }) ?? {
          // Kept in place (and skipped by the builder) so progress stays parallel to cards.
          type: "image-occlusion",
          image: "",
          occlusion: "",
          tags: card.tags,
        }
      : card.type === "basic"
      ? {
          type: "basic" as const,
          front: card.front ?? undefined,
          back: card.back ?? undefined,
          extra: card.extra ?? undefined,
          tags: card.tags,
        }
      : {
          type: "cloze" as const,
          clozeText: card.cloze_text ?? undefined,
          extra: card.extra ?? undefined,
          ...(card.one_by_one === true ? { oneByOne: true } : {}),
          tags: card.tags,
        };
}
