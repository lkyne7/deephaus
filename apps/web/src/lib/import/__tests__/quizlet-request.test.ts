import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MAX_QUIZLET_REQUEST_BYTES } from "@/lib/import/quizlet";
import { quizletImportRequest } from "@/lib/import/quizlet-request";

describe("quizletImportRequest", () => {
  it("gzips the JSON body so a 5 MB export goes well under the host's request limit", async () => {
    const content = Array.from({ length: 20_000 }, (_, i) => `Term ${i}\tcafé définition ${"x ".repeat(110)}`).join("\n");
    expect(Buffer.byteLength(content)).toBeGreaterThan(MAX_QUIZLET_REQUEST_BYTES);

    const { body, headers } = await quizletImportRequest({ content, deck_name: "Big", skip_incomplete_rows: true });
    expect(headers["Content-Type"]).toBe("application/gzip");
    const compressed = Buffer.from(await (body as Blob).arrayBuffer());
    expect(compressed.byteLength).toBeLessThan(1_000_000);
    expect(JSON.parse(gunzipSync(compressed).toString("utf8"))).toEqual({
      content,
      deck_name: "Big",
      skip_incomplete_rows: true,
    });
  });
});
