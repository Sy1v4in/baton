import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { remoteBase } from "../src/base.ts";

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd });
  return stdout.trim();
}

async function commit(repo: string, file: string): Promise<string> {
  await writeFile(join(repo, file), file);
  await git(repo, "add", file);
  await git(repo, "commit", "-m", file);
  return git(repo, "rev-parse", "HEAD");
}

const roots: string[] = [];

/** An origin repository with one commit on main, and a host clone of it made with the given clone flags. */
async function originAndClone(...cloneFlags: string[]): Promise<{ origin: string; host: string }> {
  const root = await mkdtemp(join(tmpdir(), "kanban-base-"));
  roots.push(root);
  const origin = join(root, "origin");
  await execFileAsync("git", ["init", "--initial-branch=main", origin]);
  await commit(origin, "first");
  const host = join(root, "host");
  await execFileAsync("git", ["clone", ...cloneFlags, origin, host]);
  return { origin, host };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("remoteBase", () => {
  it("brings origin/<branch> to what was merged on the remote, leaving the host's checkout where it was", async () => {
    const { origin, host } = await originAndClone();
    const checkedOut = await git(host, "rev-parse", "HEAD");
    const merged = await commit(origin, "merged-pr");
    const base = remoteBase(host, "main");

    await base.refresh();

    expect(base.ref).toBe("origin/main");
    expect(await git(host, "rev-parse", "origin/main")).toBe(merged);
    expect(await git(host, "rev-parse", "HEAD")).toBe(checkedOut);
  });

  it("creates the remote-tracking ref in a bare clone, which has no fetch refspec", async () => {
    const { origin, host } = await originAndClone("--bare");
    const merged = await commit(origin, "merged-pr");

    await remoteBase(host, "main").refresh();

    expect(await git(host, "rev-parse", "origin/main")).toBe(merged);
  });

  it("names the base branch when it cannot be fetched", async () => {
    const { host } = await originAndClone();

    await expect(remoteBase(host, "no-such-branch").refresh()).rejects.toThrow(
      "could not fetch the base branch origin/no-such-branch",
    );
  });
});
