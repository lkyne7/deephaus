import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserMediaStorage } from "../media";

const URL_ = "https://media.test/card.png";

/** What the page would have: a fetch, a cache, and the two ways to decode an image. */
function browser(options: { bitmap?: "ok" | "fails"; img?: "ok" | "fails"; type?: string }) {
  const put = vi.fn(async (_url: string, _response: Response) => {});
  const close = vi.fn();
  const images: Array<{ src: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async () =>
    new Response(new Uint8Array([1, 2, 3, 4]), {
      headers: { "content-type": options.type ?? "image/png" },
    }),
  ));
  vi.stubGlobal("caches", { open: async () => ({ put }) });
  vi.stubGlobal("createImageBitmap", vi.fn(async () => {
    if (options.bitmap !== "ok") throw new Error("The source image could not be decoded.");
    return { width: 2, height: 2, close };
  }));
  vi.stubGlobal("Image", class {
    src = "";
    naturalWidth = options.img === "ok" ? 10 : 0;
    naturalHeight = options.img === "ok" ? 10 : 0;
    constructor() { images.push(this); }
    async decode() { if (options.img !== "ok") throw new Error("decode failed"); }
  });
  const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return { put, close, images, createObjectURL, revokeObjectURL };
}

describe("browser media download", () => {
  let clone: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { clone = vi.spyOn(Response.prototype, "clone"); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("reads the file once and checks it without loading it into an <img>", async () => {
    const page = browser({ bitmap: "ok" });
    const result = await browserMediaStorage("user").download(URL_, new AbortController().signal);

    expect(result).toEqual({ localUri: URL_, bytes: 4 });
    // A clone would be a second copy of the file to release.
    expect(clone).not.toHaveBeenCalled();
    // The decoded image is released straight away, and no <img> is made.
    expect(page.close).toHaveBeenCalledTimes(1);
    expect(page.images).toHaveLength(0);
    expect(page.createObjectURL).not.toHaveBeenCalled();

    expect(page.put).toHaveBeenCalledTimes(1);
    const [url, stored] = page.put.mock.calls[0];
    expect(url).toBe(URL_);
    expect(stored.headers.get("x-deephaus-media-bytes")).toBe("4");
    expect(new Uint8Array(await stored.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("gives up on a stalled download when the library stops, and on a missing file", async () => {
    browser({ bitmap: "ok" });
    const stop = new AbortController();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    ));
    const pending = browserMediaStorage("user").download(URL_, stop.signal);
    stop.abort();
    await expect(pending).rejects.toThrow("aborted");

    vi.stubGlobal("fetch", vi.fn(async () => new Response("gone", { status: 404 })));
    await expect(
      browserMediaStorage("user").download(URL_, new AbortController().signal),
    ).rejects.toThrow("Media unavailable");
  });

  it("lets an <img> decide for a file that cannot be read as a bitmap, such as SVG", async () => {
    const page = browser({ bitmap: "fails", img: "ok", type: "image/svg+xml" });
    const result = await browserMediaStorage("user").download(URL_, new AbortController().signal);

    expect(result.bytes).toBe(4);
    expect(page.images).toHaveLength(1);
    expect(page.revokeObjectURL).toHaveBeenCalledWith("blob:test");
    expect(page.put).toHaveBeenCalledTimes(1);
  });

  it("refuses a file that does not decode either way, and stores nothing", async () => {
    const page = browser({ bitmap: "fails", img: "fails" });
    await expect(
      browserMediaStorage("user").download(URL_, new AbortController().signal),
    ).rejects.toThrow();
    expect(page.put).not.toHaveBeenCalled();
    expect(page.revokeObjectURL).toHaveBeenCalledWith("blob:test");
  });
});
