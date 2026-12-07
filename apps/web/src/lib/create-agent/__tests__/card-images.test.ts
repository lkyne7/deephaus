import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DeckAgentTurnState } from "@deephaus/llm";
import {
  askedToDraw,
  commonsCandidates,
  wikipediaCandidates,
  creditLine,
  figureScore,
  imageField,
  ownedMediaPath,
  sourceFigures,
  withoutImages,
} from "@/lib/create-agent/card-images";
import { IMAGE_GENERATION_CREDITS } from "@/lib/create-agent/credits";
import {
  DeckWorkspace,
  orderCards,
  renumber,
  type AgentWriter,
  type DeckSnapshot,
  type WorkspaceCard,
} from "@/lib/create-agent/deck-workspace";
import type { AgentAnalyst } from "@/lib/create-agent/workspace-tools";
import type { AgentEvent } from "@/lib/create-agent/events";

const SUPABASE = "https://proj.supabase.co";
const FIGURE = `${SUPABASE}/storage/v1/object/public/card-media/user-1/sources/s1/heart.png`;

const doc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2, sourcePage: 4 }, content: [{ type: "text", text: "Page 4" }] },
    { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "The heart" }] },
    { type: "paragraph", content: [{ type: "text", text: "Blood leaves the left ventricle through the aortic valve." }] },
    { type: "image", attrs: { src: FIGURE, alt: "Extracted figure" } },
    { type: "paragraph", attrs: { class: "source-figure-caption" }, content: [{ type: "text", text: "Figure 4.2 The four chambers and valves of the heart" }] },
    { type: "heading", attrs: { level: 2, sourcePage: 5 }, content: [{ type: "text", text: "Page 5" }] },
    { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "The kidney" }] },
    { type: "paragraph", content: [{ type: "text", text: "The kidney filters blood." }, { type: "image", attrs: { src: "https://example.org/kidney.png", alt: "Kidney cross-section" } }] },
  ],
};

function card(patch: Partial<WorkspaceCard> & { id: string }): WorkspaceCard {
  return {
    number: 0,
    type: "basic",
    front: null,
    back: null,
    cloze_text: null,
    extra: null,
    tags: [],
    source_id: "s1",
    source_ref: null,
    source_quote: null,
    created_at: "2026-12-04T10:00:00Z",
    sort_order: 0,
    ...patch,
  };
}

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

function snapshot(): DeckSnapshot {
  const cards = orderCards([
    card({ id: A, front: "Which valve guards the left ventricle's outflow?", back: "The aortic valve.", sort_order: 0 }),
    card({ id: B, type: "cloze", cloze_text: "The heart has {{c1::four}} chambers.", extra: "Two atria, two ventricles.", sort_order: 1 }),
    card({ id: C, type: "image-occlusion", sort_order: 2 }),
  ]);
  renumber(cards);
  return { deckId: "deck-1", deckName: "Heart", cards, sources: [{ id: "s1", title: "Cardio.pdf", type: "pdf", cardCount: 3 }], styleGuide: "", detailLevel: "medium" };
}

/** Just enough of the Supabase client: the source document, card updates and the card-media bucket. */
function fakeClient() {
  const uploads: Array<{ path: string; type: string }> = [];
  const copies: Array<[string, string]> = [];
  const updates: Array<{ id: string; values: Record<string, unknown> }> = [];
  const client = {
    from(table: string) {
      if (table === "sources") {
        const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: { edited_content: doc }, error: null }) };
        return chain;
      }
      let values: Record<string, unknown> = {};
      let id = "";
      const chain = {
        update: (v: Record<string, unknown>) => ((values = v), chain),
        eq: (_: string, value: string) => ((id = value), chain),
        select: () => chain,
        single: async () => {
          updates.push({ id, values });
          return { data: { front: null, back: null, cloze_text: null, extra: null, tags: [], updated_at: "now", ...values }, error: null };
        },
      };
      return chain;
    },
    storage: {
      from: () => ({
        upload: async (path: string, _bytes: unknown, options: { contentType: string }) => (uploads.push({ path, type: options.contentType }), { error: null }),
        copy: async (from: string, to: string) => (copies.push([from, to]), { error: null }),
        getPublicUrl: (path: string) => ({ data: { publicUrl: `${SUPABASE}/storage/v1/object/public/card-media/${path}` } }),
      }),
    },
  } as unknown as SupabaseClient;
  return { client, uploads, copies, updates };
}

function setup(analyst: Partial<AgentAnalyst> = {}, message = "Add pictures to my cards") {
  const charges: Array<{ kind: string; reserved: number; settled?: number; released?: boolean }> = [];
  const writer = {
    level: "medium",
    reserve: async (credits: number, kind: string) => {
      const entry: (typeof charges)[number] = { kind, reserved: credits };
      charges.push(entry);
      return { settle: async (n: number) => void (entry.settled = n), release: async () => void (entry.released = true) };
    },
  } as unknown as AgentWriter;
  const events: AgentEvent[] = [];
  const fake = fakeClient();
  const ws = new DeckWorkspace(fake.client, snapshot(), (event) => events.push(event), {}, {
    writer,
    analyst: analyst as AgentAnalyst,
    userId: "user-1",
    message,
  });
  const state = { webResults: [] } as unknown as DeckAgentTurnState;
  const run = (name: string, input: unknown) => ws.execute(name, input, state);
  return { ws, run, events, charges, ...fake };
}

const commonsPage = {
  index: 1,
  title: "File:Diagram_of_the_human_heart_(cropped).svg",
  imageinfo: [
    {
      thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e5/heart.svg/960px-heart.svg.png",
      width: 2000,
      mime: "image/svg+xml",
      descriptionurl: "https://commons.wikimedia.org/wiki/File:Diagram_of_the_human_heart_(cropped).svg",
      extmetadata: {
        LicenseShortName: { value: "CC BY-SA 3.0" },
        Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Wapcaplet">Wapcaplet</a>' },
        ImageDescription: { value: "Diagram of the human heart &amp; valves" },
      },
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("figures in a source", () => {
  it("reads each picture with its caption, nearby text, page and heading", () => {
    const figures = sourceFigures(doc);
    expect(figures).toHaveLength(2);
    expect(figures[0]).toMatchObject({
      src: FIGURE,
      alt: "",
      caption: "Figure 4.2 The four chambers and valves of the heart",
      page: 4,
      heading: "The heart",
    });
    expect(figures[0]!.context).toContain("aortic valve");
    expect(figures[1]).toMatchObject({ src: "https://example.org/kidney.png", alt: "Kidney cross-section", page: 5 });
  });

  it("ranks a figure by the words of the request in its caption first", () => {
    const [heart, kidney] = sourceFigures(doc);
    expect(figureScore(heart!, "heart valves")).toBeGreaterThan(figureScore(kidney!, "heart valves"));
    expect(figureScore(kidney!, "heart valves")).toBe(0);
  });
});

describe("Wikimedia Commons results", () => {
  it("keeps the resized copy, the licence and the author's name", () => {
    const [found] = commonsCandidates([commonsPage], 5);
    expect(found).toMatchObject({
      kind: "wikimedia",
      url: commonsPage.imageinfo[0]!.thumburl,
      alt: "Diagram of the human heart (cropped)",
      credit: { license: "CC BY-SA 3.0", author: "Wapcaplet" },
    });
    expect(found!.description).toContain("valves");
  });

  it("drops tiny pictures, other file types and anything not on Wikimedia's image host", () => {
    const page = (patch: object) => ({ ...commonsPage, imageinfo: [{ ...commonsPage.imageinfo[0], ...patch }] });
    expect(commonsCandidates([page({ width: 120 }), page({ mime: "application/pdf" }), page({ thumburl: "https://evil.example/x.png" })], 5)).toEqual([]);
  });

  it("writes the credit line Commons' licences ask for", () => {
    const [found] = commonsCandidates([commonsPage], 1);
    expect(creditLine(found!.credit!)).toBe(
      "*Image: *[*Diagram of the human heart \\(cropped\\)*](https://commons.wikimedia.org/wiki/File:Diagram_of_the_human_heart_(cropped).svg)* · Wapcaplet · CC BY-SA 3.0*",
    );
  });
});

describe("placing a picture", () => {
  it("puts a cloze card's front in its text and its back in the extra", () => {
    expect(imageField({ type: "basic" }, "front")).toBe("front");
    expect(imageField({ type: "basic" }, "back")).toBe("back");
    expect(imageField({ type: "cloze" }, "front")).toBe("cloze_text");
    expect(imageField({ type: "cloze" }, "back")).toBe("extra");
  });

  it("takes pictures and their credit lines out of a field", () => {
    expect(withoutImages("Answer\n\n![a](https://x/a.png)\n\n*Image: *[*t*](https://c)* · A · CC0*\n\n<img src=\"b.png\">")).toBe("Answer");
  });

  it("only copies files in the person's own card-media folder", () => {
    expect(ownedMediaPath(FIGURE, "user-1", SUPABASE)).toBe("user-1/sources/s1/heart.png");
    expect(ownedMediaPath(FIGURE, "user-2", SUPABASE)).toBeNull();
    expect(ownedMediaPath("https://other.co/storage/v1/object/public/card-media/user-1/a.png", "user-1", SUPABASE)).toBeNull();
    expect(ownedMediaPath(`${SUPABASE}/storage/v1/object/public/card-media/user-1/../user-2/a.png`, "user-1", SUPABASE)).toBeNull();
  });
});

describe("find_images and add_images", () => {
  it("finds a source figure, copies it in storage and puts it on the card's back", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
    const { run, copies, updates, events, charges } = setup();
    const found = await run("find_images", { query: "heart valves", from: ["sources"] });
    expect(found.content).toContain("[f1] Figure in “Cardio.pdf” (page 4, The heart)");
    expect(found.content).not.toContain("kidney");

    const added = await run("add_images", { items: [{ id: A, image: "f1" }] });
    expect(added.isError).toBeFalsy();
    expect(added.content).toContain("back of card 1");
    expect(copies).toHaveLength(1);
    expect(copies[0]![0]).toBe("user-1/sources/s1/heart.png");
    expect(copies[0]![1]).toMatch(/^user-1\/11111111-.*-image\.png$/);
    expect(updates[0]!.values.back).toMatch(/^The aortic valve\.\n\n!\[Figure 4\.2 The four chambers and valves of the heart\]\(https:\/\/proj\.supabase\.co\/.*\)$/);
    expect(events.some((event) => event.type === "edited")).toBe(true);
    expect(charges).toEqual([]);
  });

  it("downloads a Commons picture and adds its credit line on a cloze card's front", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("https://commons.wikimedia.org/w/api.php")) {
        expect(url).toContain("gsrsearch=heart+chambers");
        return new Response(JSON.stringify({ query: { pages: [commonsPage] } }), { headers: { "content-type": "application/json" } });
      }
      expect(url).toBe(commonsPage.imageinfo[0]!.thumburl);
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { run, uploads, updates } = setup();
    const found = await run("find_images", { query: "heart chambers", from: ["wikimedia"] });
    expect(found.content).toContain("[w1] Wikimedia Commons “Diagram of the human heart (cropped)”");

    await run("add_images", { items: [{ id: B, image: "w1", side: "front" }] });
    expect(uploads).toEqual([{ path: expect.stringMatching(/^user-1\/22222222-.*-image\.png$/), type: "image/png" }]);
    const text = String(updates[0]!.values.cloze_text);
    expect(text.startsWith("The heart has {{c1::four}} chambers.\n\n![Diagram of the human heart (cropped)](")).toBe(true);
    expect(text).toContain("\n\n*Image: *[*Diagram of the human heart \\(cropped\\)*]");
    expect(updates[0]!.values).not.toHaveProperty("extra");
  });

  it("draws a picture, charges for it and replaces the one already there", async () => {
    const drawImage = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp", free: false }));
    const { ws, run, uploads, updates, charges } = setup({ drawImage }, "Draw a picture of the heart for card 1");
    ws.deck.cards.find((c) => c.id === A)!.back = "The aortic valve.\n\n![old](https://x/old.png)";
    const added = await run("add_images", { items: [{ id: A.slice(0, 8), generate: "Cross-section of the heart showing the aortic valve", replace: true }] });
    expect(added.isError).toBeFalsy();
    expect(drawImage).toHaveBeenCalledWith("Cross-section of the heart showing the aortic valve");
    expect(uploads[0]!.type).toBe("image/webp");
    expect(updates[0]!.values.back).toMatch(/^The aortic valve\.\n\n!\[Cross-section of the heart showing the aortic valve\]\(.*\.webp\)$/);
    expect(charges).toEqual([{ kind: "image", reserved: IMAGE_GENERATION_CREDITS, settled: IMAGE_GENERATION_CREDITS }]);
  });

  it("skips picture cards and unknown ids, and refuses to draw without the drawer", async () => {
    const { run, updates } = setup();
    const result = await run("add_images", { items: [{ id: A, image: "w9" }, { id: C, generate: "a heart" }] });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("no picture w9");
    expect(result.content).toContain("picture card already");
    expect(updates).toEqual([]);
    const drawing = await run("add_images", { items: [{ id: A, generate: "a heart" }] });
    expect(drawing.content).toContain("isn't available");
  });

  it("puts several pictures on one card in one change", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
    const drawImage = vi.fn(async () => ({ bytes: new Uint8Array([1]), mimeType: "image/webp", free: true }));
    const { run, updates } = setup({ drawImage });
    await run("find_images", { query: "heart", from: ["sources"] });
    await run("add_images", { items: [{ id: A, image: "f1", side: "front" }, { id: A, generate: "aortic valve close-up" }] });
    expect(updates).toHaveLength(1);
    expect(String(updates[0]!.values.front)).toContain("![Figure 4.2");
    expect(String(updates[0]!.values.back)).toContain("![aortic valve close-up]");
  });

  it("won't draw before looking for real pictures, unless the person asked for drawings", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE);
    const drawImage = vi.fn(async () => ({ bytes: new Uint8Array([1]), mimeType: "image/webp", free: true }));
    const { run, updates } = setup({ drawImage }, "Add 5 cards with images on the front and back");
    const refused = await run("add_images", { items: [{ id: A, generate: "a heart" }] });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("Look for real pictures first");
    expect(drawImage).not.toHaveBeenCalled();

    await run("find_images", { queries: ["kidney"], from: ["sources"] });
    const drawn = await run("add_images", { items: [{ id: A, generate: "a heart" }] });
    expect(drawn.isError).toBeFalsy();
    expect(updates).toHaveLength(1);
  });

  it("searches several cards' subjects at once and groups the results", async () => {
    const wikiSearch = { query: { pages: [{ index: 1, title: "Heart", description: "Organ that pumps blood", pageimage: "Diagram_of_the_human_heart_(cropped).svg" }] } };
    const wikiFiles = { query: { pages: [{ ...commonsPage, title: "File:Diagram of the human heart (cropped).svg" }] } };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const empty = { query: { pages: [] } };
      const json = !url.includes("en.wikipedia.org") ? empty
        : !url.includes("generator=search") ? wikiFiles
        : decodeURIComponent(url).includes("heart") ? wikiSearch : empty;
      return new Response(JSON.stringify(json), { headers: { "content-type": "application/json" } });
    }));
    const { run } = setup();
    const found = await run("find_images", { queries: ["heart", "zebrafish"], from: ["wikipedia", "wikimedia"] });
    expect(found.content).toContain("“heart”:\n[w1] Lead picture of the Wikipedia article “Heart” (Organ that pumps blood): “Diagram of the human heart (cropped)”");
    expect(found.content).toContain("“zebrafish”: nothing found in Wikipedia, Wikimedia Commons.");
  });
});

describe("drawing only on request", () => {
  it("hears a request for drawn or AI pictures", () => {
    for (const message of ["Draw a picture of the heart", "illustrate card 3", "generate images for these", "use AI images", "make an image for card 2"]) {
      expect(askedToDraw(message)).toBe(true);
    }
    for (const message of ["Add pictures to the cards", "5 cards with images on the front and back", "find a photo of Ho Chi Minh"]) {
      expect(askedToDraw(message)).toBe(false);
    }
  });

  it("leaves out Wikipedia's non-free files", () => {
    const nonFree = { ...commonsPage, imageinfo: [{ ...commonsPage.imageinfo[0]!, extmetadata: { ...commonsPage.imageinfo[0]!.extmetadata, NonFree: { value: "true" } } }] };
    const article = { index: 1, title: "Poster", pageimage: "Diagram_of_the_human_heart_(cropped).svg" };
    expect(wikipediaCandidates([article], [{ ...nonFree, title: "File:Diagram of the human heart (cropped).svg" }], 3)).toEqual([]);
    expect(wikipediaCandidates([article], [{ ...commonsPage, title: "File:Diagram of the human heart (cropped).svg" }], 3)).toHaveLength(1);
  });
});
