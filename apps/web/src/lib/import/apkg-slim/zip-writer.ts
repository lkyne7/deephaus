/**
 * Builds a zip as a `Blob` out of pieces of another file. Each entry's data is
 * a slice of the original package (already compressed), so nothing is copied
 * or held in memory: the browser reads the slices only as the upload sends
 * them. Headers are written fresh, with ZIP64 fields where a size or offset
 * needs them.
 */

export interface ZipSource {
  /** The entry name as bytes (UTF-8, or whatever the source archive used). */
  nameBytes: Uint8Array;
  /** True when `nameBytes` is UTF-8 and should be flagged as such. */
  utf8: boolean;
  /** 0 = stored, 8 = deflate. `data` is already in this form. */
  method: number;
  modTime: number;
  modDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  data: Blob | Uint8Array;
}

const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;
const UTF8_FLAG = 0x0800;

function setU64(view: DataView, offset: number, value: number): void {
  view.setBigUint64(offset, BigInt(value), true);
}

function localHeader(source: ZipSource): Uint8Array {
  const zip64 = source.compressedSize >= U32_MAX || source.uncompressedSize >= U32_MAX;
  const extraLength = zip64 ? 20 : 0;
  const bytes = new Uint8Array(30 + source.nameBytes.length + extraLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, zip64 ? 45 : 20, true);
  view.setUint16(6, source.utf8 ? UTF8_FLAG : 0, true);
  view.setUint16(8, source.method, true);
  view.setUint16(10, source.modTime, true);
  view.setUint16(12, source.modDate, true);
  view.setUint32(14, source.crc32, true);
  view.setUint32(18, zip64 ? U32_MAX : source.compressedSize, true);
  view.setUint32(22, zip64 ? U32_MAX : source.uncompressedSize, true);
  view.setUint16(26, source.nameBytes.length, true);
  view.setUint16(28, extraLength, true);
  bytes.set(source.nameBytes, 30);
  if (zip64) {
    const at = 30 + source.nameBytes.length;
    view.setUint16(at, 0x0001, true);
    view.setUint16(at + 2, 16, true);
    setU64(view, at + 4, source.uncompressedSize);
    setU64(view, at + 12, source.compressedSize);
  }
  return bytes;
}

function centralRecord(source: ZipSource, offset: number): Uint8Array {
  const bigUncompressed = source.uncompressedSize >= U32_MAX;
  const bigCompressed = source.compressedSize >= U32_MAX;
  const bigOffset = offset >= U32_MAX;
  const fields = Number(bigUncompressed) + Number(bigCompressed) + Number(bigOffset);
  const extraLength = fields ? 4 + fields * 8 : 0;
  const bytes = new Uint8Array(46 + source.nameBytes.length + extraLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, fields ? 45 : 20, true); // version made by
  view.setUint16(6, fields ? 45 : 20, true); // version needed
  view.setUint16(8, source.utf8 ? UTF8_FLAG : 0, true);
  view.setUint16(10, source.method, true);
  view.setUint16(12, source.modTime, true);
  view.setUint16(14, source.modDate, true);
  view.setUint32(16, source.crc32, true);
  view.setUint32(20, bigCompressed ? U32_MAX : source.compressedSize, true);
  view.setUint32(24, bigUncompressed ? U32_MAX : source.uncompressedSize, true);
  view.setUint16(28, source.nameBytes.length, true);
  view.setUint16(30, extraLength, true);
  // comment length, disk number, internal and external attributes stay zero
  view.setUint32(42, bigOffset ? U32_MAX : offset, true);
  bytes.set(source.nameBytes, 46);
  if (fields) {
    let at = 46 + source.nameBytes.length;
    view.setUint16(at, 0x0001, true);
    view.setUint16(at + 2, fields * 8, true);
    at += 4;
    if (bigUncompressed) {
      setU64(view, at, source.uncompressedSize);
      at += 8;
    }
    if (bigCompressed) {
      setU64(view, at, source.compressedSize);
      at += 8;
    }
    if (bigOffset) setU64(view, at, offset);
  }
  return bytes;
}

function endRecords(count: number, directorySize: number, directoryOffset: number): Uint8Array {
  const zip64 = count >= U16_MAX || directorySize >= U32_MAX || directoryOffset >= U32_MAX;
  const bytes = new Uint8Array((zip64 ? 56 + 20 : 0) + 22);
  const view = new DataView(bytes.buffer);
  let at = 0;
  if (zip64) {
    view.setUint32(0, 0x06064b50, true);
    setU64(view, 4, 44); // size of the rest of this record
    view.setUint16(12, 45, true);
    view.setUint16(14, 45, true);
    setU64(view, 24, count);
    setU64(view, 32, count);
    setU64(view, 40, directorySize);
    setU64(view, 48, directoryOffset);
    view.setUint32(56, 0x07064b50, true);
    setU64(view, 64, directoryOffset + directorySize); // where the zip64 record starts
    view.setUint32(72, 1, true); // total disks
    at = 76;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, Math.min(count, U16_MAX), true);
  view.setUint16(at + 10, Math.min(count, U16_MAX), true);
  view.setUint32(at + 12, Math.min(directorySize, U32_MAX), true);
  view.setUint32(at + 16, Math.min(directoryOffset, U32_MAX), true);
  return bytes;
}

/** A zip holding `sources`, in order. */
export function buildZip(sources: ZipSource[]): Blob {
  const parts: BlobPart[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const source of sources) {
    const header = localHeader(source);
    directory.push(centralRecord(source, offset));
    parts.push(header as BlobPart, source.data as BlobPart);
    offset += header.length + source.compressedSize;
  }
  const directorySize = directory.reduce((sum, record) => sum + record.length, 0);
  parts.push(...(directory as BlobPart[]), endRecords(sources.length, directorySize, offset) as BlobPart);
  return new Blob(parts, { type: "application/octet-stream" });
}

let crcTable: Uint32Array | null = null;

/** CRC-32 of `bytes`, as zip stores it. */
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** An entry stored as is, built from bytes in memory. */
export function storedEntry(name: string, bytes: Uint8Array, when = new Date()): ZipSource {
  const modTime = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const modDate = (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  return {
    nameBytes: new TextEncoder().encode(name),
    utf8: true,
    method: 0,
    modTime,
    modDate,
    crc32: crc32(bytes),
    compressedSize: bytes.length,
    uncompressedSize: bytes.length,
    data: bytes,
  };
}
