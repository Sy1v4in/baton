import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { remoteBase } from "../src/base.ts";
import { gitRunner } from "../src/git.ts";
import { integrationBranches } from "../src/integration.ts";

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd });
  return stdout.trim();
}

async function commit(repo: string, file: string, content = file): Promise<string> {
  await writeFile(join(repo, file), content);
  await git(repo, "add", file);
  await git(repo, "commit", "-m", file);
  return git(repo, "rev-parse", "HEAD");
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * A bare origin with one commit on main, a host clone of it (the dispatcher's REPO_PATH, with its own committer
 * identity) whose origin/main is fetched, and a second clone standing for a person pushing from another machine.
 */
async function repositories(): Promise<{ origin: string; host: string; person: string }> {
  const root = await mkdtemp(join(tmpdir(), "kanban-integration-"));
  roots.push(root);
  const seed = join(root, "seed");
  await execFileAsync("git", ["init", "--initial-branch=main", seed]);
  await commit(seed, "first");
  const origin = join(root, "origin.git");
  await execFileAsync("git", ["clone", "--bare", seed, origin]);
  const host = join(root, "host");
  const person = join(root, "person");
  for (const clone of [host, person]) {
    await execFileAsync("git", ["clone", origin, clone]);
    await git(clone, "config", "user.name", "host");
    await git(clone, "config", "user.email", "host@example.com");
  }
  await remoteBase(host, "main").refresh();
  return { origin, host, person };
}

/** A sub-card's branch in the host, forked from `from` and holding one commit per file, as a builder leaves it. */
async function subCardBranch(host: string, branch: string, from: string, files: Record<string, string>): Promise<string[]> {
  const worktree = await mkdtemp(join(tmpdir(), "kanban-sub-card-"));
  roots.push(worktree);
  await git(host, "worktree", "add", "-b", branch, worktree, from);
  const commits: string[] = [];
  for (const [file, content] of Object.entries(files)) commits.push(await commit(worktree, file, content));
  await git(host, "worktree", "remove", "--force", worktree);
  return commits;
}

/** What a person pushes to the integration branch from another machine: one commit on its current tip. */
async function pushFrom(person: string, branch: string, file: string, content = file): Promise<string> {
  await git(person, "fetch", "origin");
  await git(person, "checkout", "-B", branch, `origin/${branch}`);
  const sha = await commit(person, file, content);
  await git(person, "push", "origin", `HEAD:refs/heads/${branch}`);
  return sha;
}

/** The files on a branch of the origin, by name. */
async function filesOn(origin: string, branch: string): Promise<string[]> {
  return (await git(origin, "ls-tree", "--name-only", `refs/heads/${branch}`)).split("\n");
}

function branchesOf(host: string, overrides: Partial<Parameters<typeof integrationBranches>[0]> = {}) {
  return integrationBranches({ repoPath: host, base: "origin/main", sleep: async () => {}, ...overrides });
}

// Each test drives a few dozen real git processes over three repositories: slower than the default timeout allows.
describe("integrationBranches", { timeout: 30_000 }, () => {
  it("creates a missing integration branch on origin from the fetched base", async () => {
    const { origin, host } = await repositories();

    await branchesOf(host).ensure("agent/men-9");

    expect(await git(origin, "rev-parse", "refs/heads/agent/men-9")).toBe(await git(origin, "rev-parse", "refs/heads/main"));
  });

  it("keeps an existing integration branch and the commits on it", async () => {
    const { origin, host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    const pushed = await pushFrom(person, "agent/men-9", "by-a-person");

    await branches.ensure("agent/men-9");

    expect(await git(origin, "rev-parse", "refs/heads/agent/men-9")).toBe(pushed);
  });

  it("fetches the integration branch and names the ref a sub-card forks from", async () => {
    const { host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    const pushed = await pushFrom(person, "agent/men-9", "by-a-person");

    const ref = await branches.refresh("agent/men-9");

    expect(ref).toBe("origin/agent/men-9");
    expect(await git(host, "rev-parse", ref)).toBe(pushed);
  });

  it("rebases a sub-card's branch onto the integration branch tip and pushes it fast-forward", async () => {
    const { origin, host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    await subCardBranch(host, "agent/men-1", await branches.refresh("agent/men-9"), { "orders.ts": "orders", "menu.ts": "menu" });
    const meanwhile = await pushFrom(person, "agent/men-9", "landed-before");

    const landing = await branches.land("agent/men-9", "agent/men-1");

    const tip = await git(origin, "rev-parse", "refs/heads/agent/men-9");
    expect(landing).toEqual({ status: "landed", commits: [await git(origin, "rev-parse", `${tip}^`), tip] });
    expect(await git(origin, "rev-parse", `${tip}~2`)).toBe(meanwhile);
    expect(await git(origin, "log", "--format=%s", "refs/heads/agent/men-9")).toBe(["menu.ts", "orders.ts", "landed-before", "first"].join("\n"));
    expect(await filesOn(origin, "agent/men-9")).toEqual(["first", "landed-before", "menu.ts", "orders.ts"]);
  });

  it("lets the next sub-card fork from the code of the one landed before it", async () => {
    const { host } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    await subCardBranch(host, "agent/men-1", await branches.refresh("agent/men-9"), { "orders.ts": "orders" });
    await branches.land("agent/men-9", "agent/men-1");

    await subCardBranch(host, "agent/men-2", await branches.refresh("agent/men-9"), { "menu.ts": "menu" });

    expect(await git(host, "ls-tree", "--name-only", "agent/men-2")).toBe(["first", "menu.ts", "orders.ts"].join("\n"));
  });

  it("reports a conflicting rebase with its files, leaving the integration branch where it was", async () => {
    const { origin, host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    await subCardBranch(host, "agent/men-1", await branches.refresh("agent/men-9"), { "orders.ts": "mine", "menu.ts": "menu" });
    const theirs = await pushFrom(person, "agent/men-9", "orders.ts", "theirs");

    const landing = await branches.land("agent/men-9", "agent/men-1");

    expect(landing).toEqual({ status: "conflict", files: ["orders.ts"] });
    expect(await git(origin, "rev-parse", "refs/heads/agent/men-9")).toBe(theirs);
  });

  it("keeps a commit pushed between its fetch and its push, rebasing again onto it", async () => {
    const { origin, host, person } = await repositories();
    let landing = false;
    let raced: Promise<string> | undefined;
    const hostGit = gitRunner(host);
    // The landing's first push finds a person's commit pushed after the landing fetched.
    const runGit = async (args: string[]) => {
      if (landing && raced === undefined && args[0] === "push") {
        raced = pushFrom(person, "agent/men-9", "pushed-meanwhile");
        await raced;
      }
      return hostGit(args);
    };
    const branches = branchesOf(host, { runGit });
    await branches.ensure("agent/men-9");
    await subCardBranch(host, "agent/men-1", await branches.refresh("agent/men-9"), { "orders.ts": "orders" });
    landing = true;

    expect(await branches.land("agent/men-9", "agent/men-1")).toMatchObject({ status: "landed", commits: [expect.any(String)] });
    expect(await git(origin, "log", "--format=%s", "refs/heads/agent/men-9")).toBe(["orders.ts", "pushed-meanwhile", "first"].join("\n"));
    expect(await git(origin, "rev-parse", "refs/heads/agent/men-9^")).toBe(await raced);
  });

  it("fails once its push retries are exhausted, leaving the integration branch where it was", async () => {
    const { origin, host } = await repositories();
    const hostGit = gitRunner(host);
    let landing = false;
    let pushes = 0;
    const runGit = async (args: string[]) => {
      if (landing && args[0] === "push") {
        pushes++;
        throw new Error("fatal: unable to access the remote: Connection refused");
      }
      return hostGit(args);
    };
    const branches = branchesOf(host, { runGit, attempts: 3 });
    await branches.ensure("agent/men-9");
    const created = await git(origin, "rev-parse", "refs/heads/agent/men-9");
    await subCardBranch(host, "agent/men-1", await branches.refresh("agent/men-9"), { "orders.ts": "orders" });
    landing = true;

    await expect(branches.land("agent/men-9", "agent/men-1")).rejects.toThrow("Connection refused");

    expect(pushes).toBe(3);
    expect(await git(origin, "rev-parse", "refs/heads/agent/men-9")).toBe(created);
  });

  it("never touches the host checkout nor the sub-card's own branch", async () => {
    const { host, person } = await repositories();
    await writeFile(join(host, "local-work"), "someone's uncommitted work");
    const before = {
      head: await git(host, "rev-parse", "HEAD"),
      branch: await git(host, "symbolic-ref", "HEAD"),
      status: await git(host, "status", "--porcelain"),
      worktrees: await git(host, "worktree", "list", "--porcelain"),
    };
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    await subCardBranch(host, "agent/men-1", await branches.refresh("agent/men-9"), { "orders.ts": "orders" });
    const subCardTip = await git(host, "rev-parse", "agent/men-1");
    await pushFrom(person, "agent/men-9", "landed-before");

    await branches.land("agent/men-9", "agent/men-1");

    expect({
      head: await git(host, "rev-parse", "HEAD"),
      branch: await git(host, "symbolic-ref", "HEAD"),
      status: await git(host, "status", "--porcelain"),
      worktrees: await git(host, "worktree", "list", "--porcelain"),
    }).toEqual(before);
    expect(await git(host, "rev-parse", "agent/men-1")).toBe(subCardTip);
  });

  it("starts a closing run from the fetched tip, so closing keeps a commit pushed while the reviewer ran", async () => {
    const { origin, host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    await branches.refresh("agent/men-9");
    // The reviewer commits on the host's own copy of the integration branch, while a person pushes to it.
    await subCardBranch(host, "agent/men-9", "origin/agent/men-9", { "review-fix.ts": "fix" });
    const meanwhile = await pushFrom(person, "agent/men-9", "by-a-person");
    await branches.land("agent/men-9", "agent/men-9");

    await branches.refresh("agent/men-9");
    await branches.reset("agent/men-9");
    const closed = await branches.close("agent/men-9");

    expect(closed).toEqual({ status: "pushed" });
    expect(await git(host, "rev-parse", "refs/heads/agent/men-9")).toBe(await git(host, "rev-parse", "refs/remotes/origin/agent/men-9"));
    expect(await git(origin, "merge-base", "--is-ancestor", meanwhile, "refs/heads/agent/men-9").then(() => true, () => false)).toBe(true);
    expect(await filesOn(origin, "agent/men-9")).toEqual(["by-a-person", "first", "review-fix.ts"]);
  });

  it("closes a spec by pushing the integration branch with a lease against the pre-run tip", async () => {
    const { origin, host } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    // The closing integrator's result: the integration branch, reworked on the host, from the pre-run tip.
    await subCardBranch(host, "agent/men-9", await branches.refresh("agent/men-9"), { "orders.ts": "orders", "menu.ts": "menu" });
    const before = await git(host, "rev-parse", "refs/remotes/origin/agent/men-9");

    const closed = await branches.close("agent/men-9");

    expect(closed).toEqual({ status: "pushed" });
    expect(await git(host, "rev-parse", "refs/heads/agent/men-9")).not.toBe(before);
    expect(await git(origin, "rev-parse", "refs/heads/agent/men-9")).toBe(await git(host, "rev-parse", "refs/heads/agent/men-9"));
  });

  it("refuses to close a branch whose remote moved since the pre-run fetch, and leaves it where it is", async () => {
    const { origin, host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    await branches.refresh("agent/men-9");
    await subCardBranch(host, "agent/men-9", "origin/agent/men-9", { "orders.ts": "orders" });
    const theirs = await pushFrom(person, "agent/men-9", "moved-meanwhile");

    const closed = await branches.close("agent/men-9");

    expect(closed).toEqual({ status: "lease-rejected" });
    expect(await git(origin, "rev-parse", "refs/heads/agent/men-9")).toBe(theirs);
  });

  it("reports a branch holding commits the fetched base does not as undelivered", async () => {
    const { host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    await pushFrom(person, "agent/men-9", "integrated-slice");

    expect(await branches.undelivered("agent/men-9")).toBe(true);
  });

  it("reports nothing undelivered for a branch equal to or behind the fetched base", async () => {
    const { host, person } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    expect(await branches.undelivered("agent/men-9")).toBe(false);
    // Every slice reached main through its own pull request: main moved past the integration branch.
    await pushFrom(person, "main", "delivered-slice");
    await remoteBase(host, "main").refresh();

    expect(await branches.undelivered("agent/men-9")).toBe(false);
  });

  it("reports nothing undelivered for a missing integration branch", async () => {
    const { host } = await repositories();

    expect(await branchesOf(host).undelivered("agent/men-9")).toBe(false);
  });

  it("lands two sub-cards finishing together, one after the other", async () => {
    const { origin, host } = await repositories();
    const branches = branchesOf(host);
    await branches.ensure("agent/men-9");
    const fork = await branches.refresh("agent/men-9");
    await subCardBranch(host, "agent/men-1", fork, { "orders.ts": "orders" });
    await subCardBranch(host, "agent/men-2", fork, { "menu.ts": "menu" });

    const landings = await Promise.all([branches.land("agent/men-9", "agent/men-1"), branches.land("agent/men-9", "agent/men-2")]);

    expect(landings.map((landing) => landing.status)).toEqual(["landed", "landed"]);
    expect(await git(origin, "log", "--format=%s", "refs/heads/agent/men-9")).toBe(["menu.ts", "orders.ts", "first"].join("\n"));
  });
});
