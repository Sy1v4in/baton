import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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

/** A checkout a harness that does not look at it is handed. */
export const unusedCheckout = { path: "/nowhere", baseRef: "origin/main" };

const execFileAsync = promisify(execFile);

/**
 * A git checkout whose `main` commits `tracked`, then gets `local` written to its working tree uncommitted,
 * as an operator's checkout may hold work the base ref does not have.
 */
export async function gitCheckout(
  tracked: Record<string, string> = { "README.md": "readme" },
  local: Record<string, string> = {},
): Promise<{ path: string; baseRef: string }> {
  const path = await mkdtemp(join(tmpdir(), "harness-checkout-"));
  scratch.push(path);
  const git = (...args: string[]) => execFileAsync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: path });
  await git("init", "--initial-branch=main");
  for (const [name, content] of Object.entries(tracked)) await writeFile(join(path, name), content);
  await git("add", "--all");
  await git("commit", "-m", "base");
  for (const [name, content] of Object.entries(local)) await writeFile(join(path, name), content);
  return { path, baseRef: "main" };
}
