import { fileURLToPath } from "node:url";
import { copyPoolEntries } from "./harnesses/staging.ts";

/** The vendored extension packages, next to the skills pool by default. */
export const defaultExtensionsPath = (): string => fileURLToPath(new URL("../extensions/", import.meta.url));

/** Copies whole extension packages (npm package roots, node_modules included) into a harness's extension home. */
export async function stageExtensions(poolPath: string, entries: string[], targetDir: string): Promise<void> {
  await copyPoolEntries(poolPath, entries, targetDir, "extension");
}
