import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The root layout is a server component. Importing a plain value (a string,
 * a config object) from a "use client" module gives it a client reference,
 * not the value. Its <head> held two such scripts, so whenever their chunks
 * arrived after hydration started, React suspended inside <head>, resumed with
 * its hydration cursor still there, failed to match the app shell in <body>
 * (React #418) and re-rendered the whole page. next/script is a client
 * component too, so it had the same effect in <head>.
 */
const SRC = path.resolve(__dirname, "../..");
const LAYOUT = path.join(SRC, "app/layout.tsx");

function resolveSource(specifier: string): string | null {
  if (!specifier.startsWith("@/")) return null;
  const base = path.join(SRC, specifier.slice(2));
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function isClientModule(file: string): boolean {
  return /^\s*(["'])use client\1/.test(readFileSync(file, "utf8"));
}

function namedImports(source: string): Array<{ names: string[]; specifier: string }> {
  const imports: Array<{ names: string[]; specifier: string }> = [];
  for (const match of source.matchAll(/^import\s+(?!type\b)([^;]*?)\s+from\s+["']([^"']+)["'];?$/gm)) {
    const clause = match[1] ?? "";
    const named = clause.match(/\{([^}]*)\}/)?.[1] ?? "";
    const names = named
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part && !part.startsWith("type "))
      .map((part) => part.split(/\s+as\s+/)[0]!.trim());
    const defaultName = clause.replace(/\{[^}]*\}/, "").replace(/,/g, "").trim();
    if (defaultName) names.push(defaultName);
    imports.push({ names, specifier: match[2]! });
  }
  return imports;
}

describe("root layout imports", () => {
  const source = readFileSync(LAYOUT, "utf8");

  it("takes only components from client modules", () => {
    const values: string[] = [];
    for (const { names, specifier } of namedImports(source)) {
      const file = resolveSource(specifier);
      if (!file || !isClientModule(file)) continue;
      for (const name of names) {
        if (!/^[A-Z]/.test(name)) values.push(`${name} from ${specifier}`);
      }
    }
    expect(values).toEqual([]);
  });

  it("inlines its head scripts instead of using next/script", () => {
    expect(source).not.toMatch(/from\s+["']next\/script["']/);
  });

  it("reads the pre-paint scripts from server-safe modules", () => {
    for (const specifier of ["@/lib/ui/theme-init", "@/lib/ui/card-font-config"]) {
      const file = resolveSource(specifier);
      expect(file, specifier).not.toBeNull();
      expect(isClientModule(file!), specifier).toBe(false);
    }
  });
});
