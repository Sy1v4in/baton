import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";

/** The entries of `dir` (at any depth when `recursive`), or none when it does not exist: nothing written there yet. */
export async function entriesOf(dir: string, { recursive = false }: { recursive?: boolean } = {}): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true, recursive });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/** The file's bytes, or null when it does not exist. */
export async function readBufferOrNull(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export async function readOrNull(file: string): Promise<string | null> {
  return (await readBufferOrNull(file))?.toString("utf8") ?? null;
}

export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}
