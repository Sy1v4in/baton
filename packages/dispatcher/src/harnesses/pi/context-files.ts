import { access, realpath } from "node:fs/promises";
import { join } from "node:path";
import { type GitRunner, gitRunner } from "../../git.ts";
import type { SandboxMount } from "../harness.ts";

/** The instruction files pi looks for in each ancestor of its working directory, in its own order. */
const CONTEXT_FILES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

/**
 * Read-only mounts of the host checkout's instruction files, for pi's upward context walk. The worktree sits
 * inside the checkout, which the sandbox does not mount, so pi fails to open `<checkout>/AGENTS.md` and warns at
 * every start. Only files the base ref tracks are mounted: the worktree already holds the same file, so pi skips
 * the checkout's copy and the agent's context is unchanged. A file only the host has (an `AGENTS.override.md`,
 * uncommitted work) would reach the agent's context instead, which ADR 0005 rules out.
 */
export async function checkoutContextMounts(
  checkout: { path: string; baseRef: string },
  runGit: GitRunner = gitRunner(checkout.path),
): Promise<SandboxMount[]> {
  // Tree entries keep their exact case, so AGENTS.md and AGENTS.MD never alias on a case-insensitive volume.
  const tracked = (await runGit(["ls-tree", "--name-only", checkout.baseRef, "--", ...CONTEXT_FILES])).split("\n").filter(Boolean);
  const root = await realpath(checkout.path);
  const mounts: SandboxMount[] = [];
  for (const name of tracked) {
    const hostPath = join(root, name);
    if (!(await exists(hostPath))) continue;
    mounts.push({ hostPath, sandboxPath: hostPath, readonly: true });
  }
  return mounts;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
