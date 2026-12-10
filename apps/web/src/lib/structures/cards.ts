import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { clampImageDisplayWidth, normalizeImageAspectRatio } from "@deephaus/shared";
import type { DrawnScheme } from "./draw";
import { parseScheme, STRUCTURE_MARKER } from "./scheme";

/**
 * Turns the structure markers a card writer left in card text (see scheme.ts)
 * into pictures before the cards are saved. Each drawing is stored in the
 * person's card-media folder like any card picture, so it shows on every app,
 * offline and in exports with nothing new to install.
 *
 * Nothing here throws: a marker that can't be drawn or stored becomes the name
 * the writer gave it, so a run never loses a card over a picture.
 */

/** Saves a drawing and returns the address cards use for it. */
export type StructureStore = (png: Uint8Array) => Promise<string>;

/** The marker pattern without the global flag, for a yes-or-no test that keeps no position. */
const ANY_MARKER = new RegExp(STRUCTURE_MARKER.source, "i");

/** Most drawings made for one batch of cards; markers past it fall back to their names. */
const MAX_DRAWINGS = 120;

const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A drawn structure as card text: a picture with its display width and shape, on a line of its own. */
export function structureImageHtml(url: string, name: string, drawing: Pick<DrawnScheme, "displayWidth" | "aspectRatio">): string {
  const width = clampImageDisplayWidth(drawing.displayWidth);
  const ratio = normalizeImageAspectRatio(drawing.aspectRatio);
  const style = [`width: ${width}%`, "max-width: 100%", "height: auto", ratio == null ? null : `aspect-ratio: ${ratio}`].filter(Boolean).join("; ");
  return `<img src="${escapeAttribute(url)}" alt="${escapeAttribute(name)}" data-display-width="${width}"${ratio == null ? "" : ` data-aspect-ratio="${ratio}"`} style="${style}">`;
}

/** Start and end of every cloze deletion in the text, braces matched. */
function deletionRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const opener = /\{\{c\d+::/g;
  for (let match = opener.exec(text); match; match = opener.exec(text)) {
    let depth = 0;
    let end = text.length;
    for (let index = match.index; index < text.length - 1; index++) {
      if (text.startsWith("{{", index)) {
        depth++;
        index++;
      } else if (text.startsWith("}}", index)) {
        depth--;
        index++;
        if (depth === 0) {
          end = index + 1;
          break;
        }
      }
    }
    ranges.push([match.index, end]);
    opener.lastIndex = end;
  }
  return ranges;
}

const tidy = (text: string) =>
  text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/ {2,}/g, " ")
    .replace(/ ([,.;:?])/g, "$1")
    .trim();

type Batch = { store: StructureStore; drawn: Map<string, Promise<string | null>>; count: number };

function drawingFor(batch: Batch, body: string, name: string): Promise<string | null> {
  const key = body.replace(/\s+/g, " ").trim();
  const known = batch.drawn.get(key);
  if (known) return known;
  const made = (async () => {
    if (batch.count >= MAX_DRAWINGS) return null;
    batch.count++;
    try {
      const scheme = parseScheme(body);
      if (!scheme) return null;
      // The drawer brings a canvas and a chemistry library with it; only cards with a marker pay for that.
      const { drawScheme } = await import("./draw");
      const drawing = drawScheme(scheme);
      return structureImageHtml(await batch.store(drawing.png), name, drawing);
    } catch {
      return null;
    }
  })();
  batch.drawn.set(key, made);
  return made;
}

async function drawInText(text: string, batch: Batch): Promise<string> {
  const markers = [...text.matchAll(new RegExp(STRUCTURE_MARKER.source, "gi"))];
  if (markers.length === 0) return text;
  const hidden = deletionRanges(text);
  const pieces = await Promise.all(
    markers.map(async (marker) => {
      const body = marker[1] ?? "";
      const bar = body.lastIndexOf("|");
      const name = bar >= 0 ? body.slice(bar + 1).trim() : "";
      const at = marker.index!;
      // A picture can't sit inside a blank: the blank keeps the name, which is what is typed or said.
      if (hidden.some(([start, end]) => at > start && at < end)) return name;
      const image = await drawingFor(batch, body, name || "Structure");
      return image ? `\n\n${image}\n\n` : name;
    }),
  );
  let out = "";
  let cursor = 0;
  markers.forEach((marker, index) => {
    out += text.slice(cursor, marker.index) + pieces[index];
    cursor = marker.index! + marker[0].length;
  });
  // A writer often ends the line before a marker with <br>; next to a picture that is an empty line.
  return tidy((out + text.slice(cursor)).replace(/(?:<br\s*\/?>\s*)+(?=\n\n<img )|(?<=">\n\n)(?:\s*<br\s*\/?>)+/g, ""));
}

/** True when any of the fields holds a structure marker. */
export function hasStructureMarker(...fields: Array<string | null | undefined>): boolean {
  return fields.some((field) => Boolean(field) && ANY_MARKER.test(field!));
}

/**
 * The cards with every structure marker in the named text fields drawn and
 * stored. Cards without markers are returned as they came.
 */
export async function drawCardStructures<T extends object, K extends keyof T>(cards: T[], fields: readonly K[], store: StructureStore): Promise<T[]> {
  const batch: Batch = { store, drawn: new Map(), count: 0 };
  return Promise.all(
    cards.map(async (card) => {
      const texts = fields.map((field) => card[field]);
      if (!hasStructureMarker(...texts.map((value) => (typeof value === "string" ? value : null)))) return card;
      const next = { ...card };
      for (const field of fields) {
        const value = card[field];
        if (typeof value === "string" && hasStructureMarker(value)) next[field] = (await drawInText(value, batch)) as T[K];
      }
      return next;
    }),
  );
}

/**
 * Storage for one person's drawings. The file is named by its contents, so the
 * same structure drawn again (propene turns up on many cards) is stored once.
 */
export function structureStore(supabase: SupabaseClient, userId: string): StructureStore {
  const bucket = supabase.storage.from("card-media");
  return async (png) => {
    const path = `${userId}/structures/${createHash("sha256").update(png).digest("hex").slice(0, 32)}.png`;
    const { error } = await bucket.upload(path, png, { contentType: "image/png", upsert: false, cacheControl: "31536000" });
    if (error && !/exists|duplicate/i.test(error.message)) throw new Error(error.message);
    return bucket.getPublicUrl(path).data.publicUrl;
  };
}
