import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitHubBoard } from "../src/boards/github.ts";
import { BOARD_MODULES } from "../src/boards/index.ts";
import { LinearBoard } from "../src/boards/linear.ts";
import { GitHubPublisher } from "../src/publisher.ts";

const checkouts: string[] = [];

/** A host checkout whose origin remote is `url`: opening a board reads it but never reaches the remote. */
function checkoutWithOrigin(url: string): string {
  const path = mkdtempSync(join(tmpdir(), "baton-board-"));
  checkouts.push(path);
  execFileSync("git", ["init", "--quiet"], { cwd: path });
  execFileSync("git", ["remote", "add", "origin", url], { cwd: path });
  return path;
}

afterEach(() => {
  for (const path of checkouts.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("opening a Linear board", () => {
  it("lands its cards in the checkout's origin repository and publishes nothing", async () => {
    const repoPath = checkoutWithOrigin("git@github.com:acme/menu.git");

    const opened = await BOARD_MODULES.linear.fromEnv({ LINEAR_API_KEY: "lin_api_test" }).open(repoPath);

    expect(opened.board).toBeInstanceOf(LinearBoard);
    expect(opened.repository).toBe("acme/menu");
    expect(opened.publisher).toBeUndefined();
  });
});

describe("opening a GitHub board", () => {
  it("lands its cards in the board's own repository and publishes them as pull requests", async () => {
    const env = { GITHUB_TOKEN: "ghp_test", GITHUB_OWNER: "Sy1v4in", GITHUB_REPO: "psst", GITHUB_PROJECT_NUMBER: "1" };

    const opened = await BOARD_MODULES.github.fromEnv(env).open("/repo");

    expect(opened.board).toBeInstanceOf(GitHubBoard);
    expect(opened.repository).toBe("Sy1v4in/psst");
    expect(opened.publisher).toBeInstanceOf(GitHubPublisher);
  });
});
