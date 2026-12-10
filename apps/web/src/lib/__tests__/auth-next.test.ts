import { describe, expect, it } from "vitest";
import { safeNextPath, signInPath } from "@/lib/auth-next";

describe("safeNextPath", () => {
  it.each(["/dashboard", "/decks?deck=abc", "/create#sources", "/settings/billing"])(
    "keeps the in-app path %s",
    (path) => {
      expect(safeNextPath(path)).toBe(path);
    },
  );

  it.each([
    null,
    undefined,
    "",
    "dashboard",
    "https://evil.com",
    "//evil.com",
    "/\\evil.com",
    "/\t/evil.com",
    "/\n/evil.com",
    "/\r/evil.com",
    "/%5Cevil.com".replace("%5C", "\\"),
  ])("refuses %j", (path) => {
    expect(safeNextPath(path)).toBeNull();
  });
});

describe("signInPath", () => {
  it("brings a signed-out visitor back to the page they opened", () => {
    expect(signInPath("/community/deck-1?tab=cards")).toBe("/login?next=%2Fcommunity%2Fdeck-1%3Ftab%3Dcards");
  });

  it("adds nothing for Home, an unknown page or another site", () => {
    for (const path of ["/dashboard", null, "//evil.com"]) expect(signInPath(path)).toBe("/login");
  });
});
