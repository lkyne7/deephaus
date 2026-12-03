import { describe, expect, it } from "vitest";
import { fitWithin, sniffImageMediaType } from "@/lib/sources/image-bytes";

const bytes = (...values: number[]) => new Uint8Array([...values, 0, 0, 0, 0]);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

describe("sniffImageMediaType", () => {
  it("knows each supported format by its signature", () => {
    expect(sniffImageMediaType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
    expect(sniffImageMediaType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffImageMediaType(bytes(...ascii("GIF89a")))).toBe("image/gif");
    expect(sniffImageMediaType(bytes(...ascii("GIF87a")))).toBe("image/gif");
    expect(sniffImageMediaType(bytes(...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WEBP")))).toBe("image/webp");
  });

  it("refuses everything else, whatever it is named", () => {
    expect(sniffImageMediaType(bytes(...ascii("%PDF-1.7")))).toBeNull();
    // HEIC: an ISO media box, "ftypheic".
    expect(sniffImageMediaType(bytes(0, 0, 0, 0x18, ...ascii("ftypheic")))).toBeNull();
    expect(sniffImageMediaType(bytes(...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WAVE")))).toBeNull();
    expect(sniffImageMediaType(bytes(...ascii("<svg xmlns")))).toBeNull();
    expect(sniffImageMediaType(new Uint8Array())).toBeNull();
  });
});

describe("fitWithin", () => {
  it("leaves a small picture alone", () => {
    expect(fitWithin(1200, 800, 2048)).toEqual({ width: 1200, height: 800 });
  });

  it("scales a large one down by its longest edge, keeping the ratio", () => {
    expect(fitWithin(4032, 3024, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032, 2048)).toEqual({ width: 1536, height: 2048 });
  });

  it("never returns an empty size", () => {
    expect(fitWithin(10000, 2, 100)).toEqual({ width: 100, height: 1 });
  });
});
