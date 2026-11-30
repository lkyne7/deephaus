import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/auth-next";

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
