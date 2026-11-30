import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { ownedImageDownloadUrl, sourceDocumentImageUrls } = await import("../figure-finder");

const SUPABASE = "https://abc.supabase.co";
const USER = "11111111-2222-3333-4444-555555555555";
const own = (name: string) => `${SUPABASE}/storage/v1/object/public/card-media/${USER}/source-media/src-1/${name}`;

describe("sourceDocumentImageUrls", () => {
  it("lists pictures in reading order without repeats, including nested ones", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "image", attrs: { src: own("a.png") } },
        { type: "paragraph", content: [{ type: "text", text: "hi" }] },
        { type: "toggle", content: [{ type: "toggleContent", content: [{ type: "image", attrs: { src: own("b.png") } }] }] },
        { type: "image", attrs: { src: own("a.png") } },
        { type: "image", attrs: { src: "" } },
      ],
    };
    expect(sourceDocumentImageUrls(doc)).toEqual([own("a.png"), own("b.png")]);
    expect(sourceDocumentImageUrls(null)).toEqual([]);
  });
});

describe("ownedImageDownloadUrl", () => {
  it("allows the user's own card-media files on our Supabase", () => {
    expect(ownedImageDownloadUrl(own("p%201.png"), USER, SUPABASE)).toBe(own("p%201.png"));
  });

  it("refuses other hosts, buckets, users and path tricks", () => {
    expect(ownedImageDownloadUrl(own("a.png").replace("abc.supabase.co", "evil.example"), USER, SUPABASE)).toBeNull();
    expect(ownedImageDownloadUrl(own("a.png").replace("card-media", "private"), USER, SUPABASE)).toBeNull();
    expect(ownedImageDownloadUrl(own("a.png"), "99999999-2222-3333-4444-555555555555", SUPABASE)).toBeNull();
    expect(
      ownedImageDownloadUrl(`${SUPABASE}/storage/v1/object/public/card-media/${USER}/%2e%2e/other/a.png`, USER, SUPABASE),
    ).toBeNull();
    expect(ownedImageDownloadUrl("not a url", USER, SUPABASE)).toBeNull();
  });
});
