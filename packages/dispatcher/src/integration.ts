import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteBase } from "./base.ts";
import type { Closing, IntegrationBranches, Landing } from "./dispatcher.ts";
import { type GitRunner, gitRunner } from "./git.ts";
import { type Sleep, sleepFor, withRetries } from "./retries.ts";

export type IntegrationOptions = {
  /** The host checkout; its origin remote holds the integration branches. Its checked-out branch is never touched. */
  repoPath: string;
  /** The fetched ref a missing integration branch is created from, e.g. `origin/main`. */
  base: string;
  runGit?: GitRunner;
  /** How many times a failing push is tried, as the publisher does. */
  attempts?: number;
  /** How many times a landing rebases, when someone pushed to the integration branch after each fetch. */
  rebaseAttempts?: number;
  sleep?: Sleep;
};

/**
 * A spec's integration branches on the host checkout's origin remote (ADR 0009). The rebase runs in a detached,
 * temporary worktree out of the checkout, so neither the branch checked out in it nor the sub-card's own branch
 * move; only the integration branch on the remote does, always fast-forward, keeping what anyone pushed to it.
 * Its git work runs one operation at a time: sub-cards finishing together never contend for the same ref locks.
 */
export function integrationBranches(options: IntegrationOptions): IntegrationBranches {
  const runGit = options.runGit ?? gitRunner(options.repoPath);
  const attempts = options.attempts ?? 3;
  const rebaseAttempts = options.rebaseAttempts ?? 3;
  const sleep = options.sleep ?? sleepFor;
  let queue: Promise<unknown> = Promise.resolve();

  function serially<T>(operation: () => Promise<T>): Promise<T> {
    const next = queue.then(operation, operation);
    queue = next.catch(() => {});
    return next;
  }

  /** The integration branch is a sub-card's fetched base: fetched like the base, into its remote-tracking ref. */
  async function refresh(name: string): Promise<string> {
    const branch = remoteBase(options.repoPath, name, runGit);
    await branch.refresh();
    return branch.ref;
  }

  /** Rebases the worktree's commits onto `onto`; a conflict is aborted and named by its files, any other failure thrown. */
  async function rebase(worktree: string, onto: string): Promise<Landing | null> {
    try {
      await runGit(["-C", worktree, "rebase", onto]);
      return null;
    } catch (error) {
      const files = (await runGit(["-C", worktree, "diff", "--name-only", "--diff-filter=U"]).catch(() => "")).split("\n").filter(Boolean);
      await runGit(["-C", worktree, "rebase", "--abort"]).catch(() => {});
      if (files.length === 0) throw error;
      return { status: "conflict", files };
    }
  }

  /** Pushes `sha` fast-forward onto the branch: `false` when the remote moved, a failure retried like the publisher's. */
  function pushFastForward(sha: string, name: string): Promise<boolean> {
    return withRetries(
      async () => {
        try {
          await runGit(["push", "origin", `${sha}:refs/heads/${name}`]);
          return true;
        } catch (error) {
          // A non-fast-forward push: someone pushed since the fetch. A hook or protection refusal reads `[remote rejected]`.
          if (describe(error).includes("[rejected]")) return false;
          throw error;
        }
      },
      attempts,
      sleep,
    );
  }

  async function land(name: string, branch: string, worktree: string): Promise<Landing> {
    for (let attempt = 0; attempt < rebaseAttempts; attempt++) {
      const ref = await refresh(name);
      const tip = (await runGit(["rev-parse", ref])).trim();
      const conflict = await rebase(worktree, ref);
      if (conflict) return conflict;
      const head = (await runGit(["-C", worktree, "rev-parse", "HEAD"])).trim();
      if (await pushFastForward(head, name)) {
        const commits = (await runGit(["rev-list", "--reverse", `${tip}..${head}`])).split("\n").filter(Boolean);
        return { status: "landed", commits };
      }
    }
    throw new Error(`the integration branch ${name} kept moving: ${rebaseAttempts} rebases were each overtaken by a push`);
  }

  /**
   * Pushes the integration branch with `--force-with-lease` against the tip fetched before the closing integrator
   * ran: the lease expects the remote-tracking ref, which the run never refreshes. A `[rejected]` push means the
   * lease check failed (someone pushed since), not a fast-forward that cannot happen under force; any other failure
   * is thrown and the caller blocks the spec.
   */
  function close(name: string): Promise<Closing> {
    return serially(async () => {
      const expected = (await runGit(["rev-parse", `refs/remotes/origin/${name}`])).trim();
      try {
        await runGit([
          "push",
          `--force-with-lease=refs/heads/${name}:${expected}`,
          "origin",
          `refs/heads/${name}:refs/heads/${name}`,
        ]);
        return { status: "pushed" };
      } catch (error) {
        if (describe(error).includes("[rejected]")) return { status: "lease-rejected" };
        throw error;
      }
    });
  }

  async function existsOnRemote(name: string): Promise<boolean> {
    return (await runGit(["ls-remote", "--heads", "origin", `refs/heads/${name}`])).trim() !== "";
  }

  /**
   * Whether the integration branch on the remote holds commits the fetched base does not: listed first, since a
   * branch no sub-card ever landed on was never created, and then holds nothing to deliver.
   */
  async function undelivered(name: string): Promise<boolean> {
    if (!(await withRetries(() => existsOnRemote(name), attempts, sleep))) return false;
    const ref = await refresh(name);
    const ahead = await runGit(["rev-list", "--count", `${options.base}..${ref}`]);
    return Number(ahead.trim()) > 0;
  }

  return {
    ensure: (name) =>
      serially(() =>
        withRetries(
          async () => {
            if (await existsOnRemote(name)) return;
            await runGit(["push", "origin", `${options.base}:refs/heads/${name}`]);
          },
          attempts,
          sleep,
        ),
      ),
    refresh: (name) => serially(() => refresh(name)),
    // Refused while the branch is checked out in a worktree (a run's preserved one): the caller blocks the spec.
    reset: (name) => serially(() => runGit(["branch", "--force", name, `refs/remotes/origin/${name}`]).then(() => {})),
    close: (name) => close(name),
    undelivered: (name) => serially(() => undelivered(name)),
    land: (name, branch) =>
      serially(async () => {
        const worktree = await mkdtemp(join(tmpdir(), "baton-land-"));
        try {
          await runGit(["worktree", "add", "--detach", worktree, branch]);
          return await land(name, branch, worktree);
        } finally {
          // Cleanup never turns a landing into a failure: the work is on the remote, or the failure already said why.
          await rm(worktree, { recursive: true, force: true });
          await runGit(["worktree", "prune"]).catch(() => {});
        }
      }),
  };
}

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
