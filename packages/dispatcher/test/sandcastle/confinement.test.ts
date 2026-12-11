import { readdir, readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = fileURLToPath(new URL("../../src/", import.meta.url));
/** A static or dynamic import of Sandcastle or one of its subpaths. */
const sandcastleImport = /(?:from\s+|import\s*\(\s*)["']@ai-hero\/sandcastle(?:\/[^"']*)?["']/;

/** The source files of the dispatcher that import Sandcastle, relative to `src/`. */
async function importingSandcastle(): Promise<string[]> {
  const files = (await readdir(src, { recursive: true })).filter((file) => file.endsWith(".ts"));
  const importing: string[] = [];
  for (const file of files) if (sandcastleImport.test(await readFile(join(src, file), "utf8"))) importing.push(file);
  return importing;
}

describe("Sandcastle", () => {
  it("is imported only under src/sandcastle/, so the rest of the dispatcher never depends on it (ADR 0010)", async () => {
    const importing = await importingSandcastle();

    expect(importing).toContain(join("sandcastle", "runner.ts"));
    expect(importing.filter((file) => !file.startsWith(`sandcastle${sep}`))).toEqual([]);
  });
});
