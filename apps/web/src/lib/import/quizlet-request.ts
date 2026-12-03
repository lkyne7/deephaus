import { QUIZLET_GZIP_CONTENT_TYPE } from "@/lib/import/quizlet";

export type QuizletImportPayload = {
  content: string;
  deck_name?: string;
  skip_incomplete_rows?: boolean;
};

/**
 * Body and headers for POST /api/import/quizlet. The JSON is gzipped where the
 * browser can (every current browser and Electron), because Vercel refuses
 * request bodies over 4.5 MB and exports may be up to 5 MB; text shrinks
 * several times over.
 */
export async function quizletImportRequest(
  payload: QuizletImportPayload,
): Promise<{ body: BodyInit; headers: Record<string, string> }> {
  const json = JSON.stringify(payload);
  if (typeof CompressionStream === "undefined") {
    return { body: json, headers: { "Content-Type": "application/json" } };
  }
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
  const body = await new Response(stream).blob();
  return { body, headers: { "Content-Type": QUIZLET_GZIP_CONTENT_TYPE } };
}
