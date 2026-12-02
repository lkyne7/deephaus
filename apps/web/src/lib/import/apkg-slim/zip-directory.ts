/**
 * Reads a zip's list of entries straight from a `Blob`, a few small slices at
 * a time, so a multi-gigabyte Anki package is never loaded into memory. Only
 * what an .apkg needs is supported: stored and deflated entries, ZIP64, no
 * encryption, one disk.
 */

export interface ZipEntry {
  name: string;
  /** The name exactly as the archive wrote it. */
  nameBytes: Uint8Array;
  /** General purpose bit flags. */
  flags: number;
  /** 0 = stored, 8 = deflate. */
  method: number;
  modTime: number;
  modDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
/** A directory larger than this is not an Anki package we can plan for. */
const MAX_DIRECTORY_BYTES = 512 * 1024 * 1024;
/** Extra bytes read past a local header's fixed part, to cover its name and extra field in one read. */
const LOCAL_HEADER_SLACK = 512;

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipFormatError";
  }
}

async function readBytes(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function u64(data: DataView, offset: number): number {
  const value = data.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipFormatError("Zip offset is too large.");
  return Number(value);
}

const utf8 = new TextDecoder("utf-8");

/** List every entry of the zip in `file`, in directory order. */
export async function readZipDirectory(file: Blob): Promise<ZipEntry[]> {
  if (file.size < EOCD_MIN) throw new ZipFormatError("Not a zip file.");
  const tailStart = Math.max(0, file.size - (EOCD_MIN + MAX_COMMENT + 20));
  const tail = await readBytes(file, tailStart, file.size);
  const tailView = view(tail);
  let eocd = -1;
  for (let i = tail.length - EOCD_MIN; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipFormatError("Not a zip file.");

  let entryCount = tailView.getUint16(eocd + 10, true);
  let directorySize = tailView.getUint32(eocd + 12, true);
  let directoryOffset = tailView.getUint32(eocd + 16, true);

  const needsZip64 = entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff;
  const locator = eocd - 20;
  if (needsZip64 || (locator >= 0 && tailView.getUint32(locator, true) === ZIP64_LOCATOR_SIG)) {
    if (locator < 0 || tailView.getUint32(locator, true) !== ZIP64_LOCATOR_SIG) {
      throw new ZipFormatError("Zip64 directory is missing.");
    }
    const recordOffset = u64(tailView, locator + 8);
    const record = view(await readBytes(file, recordOffset, recordOffset + 56));
    if (record.byteLength < 56 || record.getUint32(0, true) !== ZIP64_EOCD_SIG) {
      throw new ZipFormatError("Zip64 directory is damaged.");
    }
    entryCount = u64(record, 32);
    directorySize = u64(record, 40);
    directoryOffset = u64(record, 48);
  }

  if (directorySize > MAX_DIRECTORY_BYTES || directoryOffset + directorySize > file.size) {
    throw new ZipFormatError("Zip directory is damaged.");
  }
  const directory = await readBytes(file, directoryOffset, directoryOffset + directorySize);
  const data = view(directory);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let i = 0; i < entryCount; i += 1) {
    if (at + 46 > directory.length || data.getUint32(at, true) !== CENTRAL_SIG) {
      throw new ZipFormatError("Zip directory is damaged.");
    }
    const flags = data.getUint16(at + 8, true);
    if (flags & 0x1) throw new ZipFormatError("Encrypted zip entries are not supported.");
    const nameLength = data.getUint16(at + 28, true);
    const extraLength = data.getUint16(at + 30, true);
    const commentLength = data.getUint16(at + 32, true);
    let compressedSize = data.getUint32(at + 20, true);
    let uncompressedSize = data.getUint32(at + 24, true);
    let localHeaderOffset = data.getUint32(at + 42, true);
    const nameBytes = directory.slice(at + 46, at + 46 + nameLength);

    // ZIP64 extra field: the 64-bit values, in this order, for each field above that is all ones.
    let extraAt = at + 46 + nameLength;
    const extraEnd = extraAt + extraLength;
    while (extraAt + 4 <= extraEnd) {
      const id = data.getUint16(extraAt, true);
      const size = data.getUint16(extraAt + 2, true);
      if (id === 0x0001) {
        let field = extraAt + 4;
        if (uncompressedSize === 0xffffffff) {
          uncompressedSize = u64(data, field);
          field += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = u64(data, field);
          field += 8;
        }
        if (localHeaderOffset === 0xffffffff) localHeaderOffset = u64(data, field);
      }
      extraAt += 4 + size;
    }

    entries.push({
      name: utf8.decode(nameBytes),
      nameBytes,
      flags,
      method: data.getUint16(at + 10, true),
      modTime: data.getUint16(at + 12, true),
      modDate: data.getUint16(at + 14, true),
      crc32: data.getUint32(at + 16, true),
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * Read one entry's stored (still compressed) bytes, and where they start in
 * the file. One read covers the local header and the data in the usual case.
 */
export async function readEntryData(
  file: Blob,
  entry: ZipEntry,
): Promise<{ data: Uint8Array; dataStart: number }> {
  const guess = 30 + entry.nameBytes.length + LOCAL_HEADER_SLACK;
  const end = Math.min(file.size, entry.localHeaderOffset + guess + entry.compressedSize);
  const chunk = await readBytes(file, entry.localHeaderOffset, end);
  const header = view(chunk);
  if (chunk.length < 30 || header.getUint32(0, true) !== LOCAL_SIG) {
    throw new ZipFormatError(`Zip entry "${entry.name}" is damaged.`);
  }
  const headerLength = 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + headerLength;
  if (dataStart + entry.compressedSize > file.size) {
    throw new ZipFormatError(`Zip entry "${entry.name}" is cut short.`);
  }
  if (headerLength + entry.compressedSize <= chunk.length) {
    return { data: chunk.subarray(headerLength, headerLength + entry.compressedSize), dataStart };
  }
  // An unusually long extra field: read the data on its own.
  return { data: await readBytes(file, dataStart, dataStart + entry.compressedSize), dataStart };
}

/** Where an entry's stored bytes start in the file. */
export async function entryDataStart(file: Blob, entry: ZipEntry): Promise<number> {
  const chunk = await readBytes(file, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  const header = view(chunk);
  if (chunk.length < 30 || header.getUint32(0, true) !== LOCAL_SIG) {
    throw new ZipFormatError(`Zip entry "${entry.name}" is damaged.`);
  }
  return entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
}

/** Turn an entry's stored bytes back into the file's bytes. */
export async function inflateEntry(entry: ZipEntry, data: Uint8Array): Promise<Uint8Array> {
  if (entry.method === 0) return data;
  if (entry.method !== 8) throw new ZipFormatError(`Zip entry "${entry.name}" uses an unsupported compression.`);
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** True when this browser can inflate zip entries without a library. */
export function canReadZipEntries(): boolean {
  return typeof DecompressionStream !== "undefined" && typeof Blob.prototype.arrayBuffer === "function";
}
