import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));

import { alternateAppOrigin } from "@/lib/site/url";
import { notionRedirectUri } from "@/lib/notion/client";
import { googleDriveRedirectUri } from "@/lib/google-drive/client";

describe("alternate app hosts", () => {
  it("recognises only the https beta host", () => {
    expect(alternateAppOrigin("https://beta.dekki.ai")).toBe("https://beta.dekki.ai");
    expect(alternateAppOrigin("https://BETA.dekki.ai/")).toBe("https://beta.dekki.ai");
    expect(alternateAppOrigin("http://beta.dekki.ai")).toBeNull();
    expect(alternateAppOrigin("https://beta.dekki.ai:8443")).toBeNull();
    expect(alternateAppOrigin("https://beta.dekki.ai.example.com")).toBeNull();
    expect(alternateAppOrigin("https://www.deephaus.ai")).toBeNull();
    expect(alternateAppOrigin("not a url")).toBeNull();
  });
});

describe("integration callbacks", () => {
  const saved = { ...process.env };

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = "https://www.deephaus.ai";
    process.env.NOTION_REDIRECT_URI = "https://www.deephaus.ai/api/notion/callback";
    delete process.env.GOOGLE_REDIRECT_URI;
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it("send beta users back to the beta host", () => {
    expect(notionRedirectUri("https://beta.dekki.ai")).toBe("https://beta.dekki.ai/api/notion/callback");
    expect(googleDriveRedirectUri("https://beta.dekki.ai")).toBe(
      "https://beta.dekki.ai/api/google-drive/callback",
    );
  });

  it("keep the configured production callback everywhere else", () => {
    expect(notionRedirectUri("https://deephaus.ai")).toBe("https://www.deephaus.ai/api/notion/callback");
    expect(googleDriveRedirectUri("https://deephaus.ai")).toBe(
      "https://www.deephaus.ai/api/google-drive/callback",
    );
  });
});
