/**
 * PDF.js for the browser, fetched the first time a document is opened. The
 * viewer half reads the library from `globalThis.pdfjsLib` as it loads, so the
 * library goes there first. The worker and the files a document may ask for
 * (fonts, character maps, image decoders) are served from `public/pdfjs`,
 * copied there by `next.config.ts`.
 */

export type PdfJsLib = typeof import("pdfjs-dist");
export type PdfJsViewer = typeof import("pdfjs-dist/web/pdf_viewer.mjs");
export type PdfJs = { lib: PdfJsLib; viewer: PdfJsViewer; assets: string };

const ASSETS = process.env.NEXT_PUBLIC_PDFJS_ASSETS ?? "";

let loading: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  if (!loading) {
    const attempt = (async () => {
      if (!ASSETS) throw new Error("PDF.js assets are not set up.");
      const lib = await import("pdfjs-dist");
      (globalThis as { pdfjsLib?: unknown }).pdfjsLib = lib;
      lib.GlobalWorkerOptions.workerSrc = `${ASSETS}/pdf.worker.min.mjs`;
      const viewer = await import("pdfjs-dist/web/pdf_viewer.mjs");
      return { lib, viewer, assets: ASSETS };
    })();
    // A failed fetch (offline, a deploy mid-flight) is tried again next time.
    attempt.catch(() => {
      if (loading === attempt) loading = null;
    });
    loading = attempt;
  }
  return loading;
}

/** What `getDocument` needs to find the fonts, character maps and decoders. */
export function pdfAssetOptions(assets: string) {
  return {
    cMapUrl: `${assets}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}/standard_fonts/`,
    wasmUrl: `${assets}/wasm/`,
    iccUrl: `${assets}/iccs/`,
  };
}
