import { describe, expect, it } from "vitest";
import { sqliteCacheSizeKb } from "../cache-size";

describe("sqliteCacheSizeKb", () => {
  it("leaves a browser tab on PowerSync's default", () => {
    expect(sqliteCacheSizeKb(false, 8)).toBeUndefined();
    expect(sqliteCacheSizeKb(false, undefined)).toBeUndefined();
  });

  it("gives the desktop app room for an imported collection", () => {
    expect(sqliteCacheSizeKb(true, 8)).toBe(256 * 1024);
    expect(sqliteCacheSizeKb(true, undefined)).toBe(256 * 1024);
  });

  it("asks for less on a computer with less memory, and nothing extra on a small one", () => {
    expect(sqliteCacheSizeKb(true, 4)).toBe(128 * 1024);
    expect(sqliteCacheSizeKb(true, 2)).toBeUndefined();
  });
});
