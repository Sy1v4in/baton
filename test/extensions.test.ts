import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stageExtensions } from "../src/extensions.ts";

const scratch: string[] = [];

async function fixture(): Promise<{ pool: string; target: string }> {
  const root = await mkdtemp(join(tmpdir(), "ext-test-"));
  scratch.push(root);
  const pool = join(root, "pool");
  const target = join(root, "target");
  await mkdir(join(pool, "a", "node_modules", "dep"), { recursive: true });
  await writeFile(join(pool, "a", "index.ts"), "export default () => {};\n");
  await writeFile(join(pool, "a", "node_modules", "dep", "main.js"), "module.exports = 1;\n");
  return { pool, target };
}

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("stageExtensions", () => {
  it("copies whole pool entries (node_modules included) into the target dir", async () => {
    const { pool, target } = await fixture();

    await stageExtensions(pool, ["a"], target);

    expect(await readdir(join(target, "a"))).toContain("index.ts");
    expect(await readFile(join(target, "a", "node_modules", "dep", "main.js"), "utf8")).toBe("module.exports = 1;\n");
  });

  it("names unknown pool entries", async () => {
    const { pool, target } = await fixture();
    await expect(stageExtensions(pool, ["missing"], target)).rejects.toThrow(
      'extensions/pool has no extension "missing"',
    );
  });
});
