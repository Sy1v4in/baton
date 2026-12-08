import { cp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The vendored extension packages, next to the skills pool by default. */
export const defaultExtensionsPath = (): string => fileURLToPath(new URL("../extensions/", import.meta.url));

/** Copies whole extension packages (npm package roots, node_modules included) into a harness's extension home. */
export async function stageExtensions(poolPath: string, entries: string[], targetDir: string): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  for (const name of entries) {
    const source = join(poolPath, name);
    if (!existsSync(source)) throw new Error(`extensions/pool has no extension "${name}"`);
    await cp(source, join(targetDir, name), { recursive: true });
  }
}
