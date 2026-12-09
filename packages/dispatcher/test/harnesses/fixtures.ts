import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rule } from "../../src/rules.ts";

export const rule: Rule = {
  role: "builder",
  trigger: "Ready",
  claim: "In progress",
  success: "In review",
  failure: "Blocked",
  promptFile: "builder.md",
  model: "sonnet",
  harness: "claude",
};

/** Records every (model, options) a harness hands its Sandcastle provider factory. */
export function recordingProvider<O>(): { calls: Array<{ model: string; options: O | undefined }>; factory: never } {
  const calls: Array<{ model: string; options: O | undefined }> = [];
  const factory = (model: string, options?: O) => {
    calls.push({ model, options });
    return { name: "recorded" };
  };
  return { calls, factory: factory as never };
}

const scratch: string[] = [];

export async function cleanScratch(): Promise<void> {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

/** A pool dir holding one directory per entry, each with an index file and a nested file. */
export async function fixturePool(entries: string[]): Promise<string> {
  const pool = await mkdtemp(join(tmpdir(), "harness-pool-"));
  scratch.push(pool);
  for (const name of entries) {
    await mkdir(join(pool, name, "nested"), { recursive: true });
    await writeFile(join(pool, name, "SKILL.md"), `# ${name}\n`);
    await writeFile(join(pool, name, "nested", "file.txt"), "nested\n");
  }
  return pool;
}
