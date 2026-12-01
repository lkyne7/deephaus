import { PDFDocument } from "pdf-lib";

/**
 * Small PDFs holding only the pages one OCR request needs. Sending the whole
 * document with a page list fails for long books (Mistral OCR refuses
 * documents over 1,000 pages, and large files) and makes the service fetch
 * the full file for every batch. A batch of a few pages has neither problem.
 */

/**
 * The PDF parsed once for cutting batches out of it, or null if pdf-lib can't
 * read it or the file is encrypted. pdf-lib loads a "secured" PDF (one that
 * opens without a password but restricts copying) without decrypting it, and
 * pages copied out of it keep their encrypted contents in a file that no longer
 * says how to decrypt them: OCR received blank pages. The caller sends the
 * original document instead.
 */
export async function loadPdfForSubsets(data: Uint8Array): Promise<PDFDocument | null> {
  try {
    const document = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false });
    return document.isEncrypted ? null : document;
  } catch {
    return null;
  }
}

/** A data URL of a new PDF with just these pages (1-based), in this order. */
export async function pdfSubsetDataUrl(source: PDFDocument, pageNumbers: number[]): Promise<string> {
  const subset = await PDFDocument.create({ updateMetadata: false });
  const pages = await subset.copyPages(source, pageNumbers.map((pageNumber) => pageNumber - 1));
  for (const page of pages) subset.addPage(page);
  const bytes = await subset.save({ useObjectStreams: true });
  return `data:application/pdf;base64,${Buffer.from(bytes).toString("base64")}`;
}
