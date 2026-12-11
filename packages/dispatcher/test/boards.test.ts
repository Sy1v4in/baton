import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitHubBoard } from "../src/boards/github.ts";
import { BOARD_MODULES } from "../src/boards/index.ts";
import { LinearBoard } from "../src/boards/linear.ts";
import type { CardKey, Repository } from "@baton/dispatcher-records";
import type { Card, CardId } from "../src/board.ts";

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

function card(key: string): Card {
  return { id: `card-${key}` as CardId, key: key as CardKey, repository: "acme/menu" as Repository, title: "", description: "", state: "Ready", delegated: true, autopilot: false, target: "local", blockedBy: [], hasSubCards: false };
}

/** Test ids are plain strings; branded where a card id is expected. */
function cardId(id: string): CardId {
  return id as CardId;
}

const githubEnv = { GITHUB_TOKEN: "ghp_test", GITHUB_OWNER: "Sy1v4in", GITHUB_REPO: "psst", GITHUB_PROJECT_NUMBER: "1" };

describe("opening a Linear board", () => {
  it("lands its cards in the checkout's origin repository", async () => {
    const repoPath = checkoutWithOrigin("git@github.com:acme/menu.git");

    const opened = await BOARD_MODULES.linear.fromEnv({ LINEAR_API_KEY: "lin_api_test" }).open(repoPath);

    expect(opened.board).toBeInstanceOf(LinearBoard);
    expect(opened.repository).toBe("acme/menu");
  });
});

describe("opening a GitHub board", () => {
  it("lands its cards in the board's own repository", async () => {
    const opened = await BOARD_MODULES.github.fromEnv(githubEnv).open("/repo");

    expect(opened.board).toBeInstanceOf(GitHubBoard);
    expect(opened.repository).toBe("Sy1v4in/psst");
  });
});

describe("referencing a card from a pull request", () => {
  it("names a GitHub card by its issue number", () => {
    expect(BOARD_MODULES.github.fromEnv(githubEnv).cardReference(card("12"))).toBe("#12");
  });

  it("names a Linear card by its identifier, which Linear links after a magic word", () => {
    expect(BOARD_MODULES.linear.fromEnv({ LINEAR_API_KEY: "lin_api_test" }).cardReference(card("MEN-123"))).toBe("MEN-123");
  });
});
