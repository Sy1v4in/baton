import { setTimeout as sleep } from "node:timers/promises";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { RecordsWriter } from "@kanban-agents/dispatcher-records";
import { remoteBase } from "./base.ts";
import type { Board } from "./board.ts";
import { GitHubBoard } from "./boards/github.ts";
import { LinearBoard } from "./boards/linear.ts";
import type { AppConfig } from "./config.ts";
import { boardId, loadConfig, originRepository } from "./config.ts";
import { Dispatcher } from "./dispatcher.ts";
import { gitRunner } from "./git.ts";
import { networkFailure } from "./network.ts";
import { validateConfig } from "./rules.ts";
import { defaultSandboxes, SandcastleRunner } from "./runner.ts";
import { GitHubPublisher } from "./publisher.ts";

/** The repository the board's cards land in, named on every Linear card and in the dispatcher status. */
async function boardRepository(config: AppConfig): Promise<string> {
  if (config.board.kind === "github") return `${config.board.github.owner}/${config.board.github.repo}`;
  // Linear issues name no repository: their work lands in the one REPO_PATH was cloned from.
  return originRepository(gitRunner(config.repoPath));
}

function buildBoard(config: AppConfig, repository: string): Board {
  if (config.board.kind === "github") {
    return new GitHubBoard({
      ...config.board.github,
      // The unowned predicate follows the rules: only cards in a trigger state are dispatchable.
      triggerState: config.dispatcher.rules[0]?.trigger,
    });
  }
  return new LinearBoard({ ...config.board.linear, repository });
}

function describeBoard(config: AppConfig): string {
  if (config.board.kind === "github") {
    const github = config.board.github;
    return `GitHub project #${github.projectNumber} on ${github.owner}/${github.repo}`;
  }
  return `Linear team ${config.board.linear.teamKey}`;
}

const config = loadConfig(process.env);
await assertWorktree(config.repoPath);
const repository = await boardRepository(config);
const board = buildBoard(config, repository);
const base = remoteBase(config.repoPath, config.baseBranch);

const runner = new SandcastleRunner({
  repoPath: config.repoPath,
  base,
  harnesses: config.harnesses,
  sandboxes: defaultSandboxes,
});
const publisher =
  config.board.kind === "github"
    ? new GitHubPublisher({
        token: config.board.github.token,
        owner: config.board.github.owner,
        repo: config.board.github.repo,
        repoPath: config.repoPath,
      })
    : undefined;
const dispatcher = new Dispatcher(board, runner, config.dispatcher, {
  records: new RecordsWriter({ dir: config.recordsDir, secrets: config.secrets }),
  boardId: boardId(config.board),
  repositories: [repository],
  pollIntervalMs: config.pollIntervalMs,
  dashboardUrl: config.dashboardUrl,
  publisher,
});

// Before anything reaches the board or the remote: a second dispatcher on this host stops here (ADR 0007).
await dispatcher.takeBoard();
// Fetched once before polling so a wrong BASE_BRANCH or an unreachable remote fails at startup.
await base.refresh();
validateConfig(config.dispatcher, await board.states());

// First signal stops gracefully (agents report on their cards); a second one kills the process.
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => shutdown.abort());

const watched = config.dispatcher.rules.map((rule) => `"${rule.trigger}" -> ${rule.role}`).join(", ");
console.info(
  `Watching ${describeBoard(config)} (label "${config.dispatcher.label}") every ${config.pollIntervalMs / 1000}s: ${watched}`,
);
console.info(`Recording runs in ${config.recordsDir}`);

/** The dispatcher checks out agent branches into the repo, so a warm-up must start from a real worktree. */
async function assertWorktree(repoPath: string): Promise<void> {
  try {
    await stat(join(repoPath, ".git"));
  } catch {
    throw new Error(`REPO_PATH is not a git worktree (no .git inside): ${repoPath}`);
  }
}

while (!shutdown.signal.aborted) {
  try {
    await dispatcher.tick();
  } catch (error) {
    // A dropped connection is transient and the next poll reads the board again: one line is enough.
    const failure = networkFailure(error);
    if (failure) console.warn(`Poll failed (network: ${failure}), retrying next poll`);
    else console.error("Poll failed:", error);
  }
  try {
    await sleep(config.pollIntervalMs, undefined, { signal: shutdown.signal });
  } catch {
    // Shutdown aborted the wait; the loop condition ends the polling.
  }
}

console.info("Stopping running agents...");
await dispatcher.stopAll("the dispatcher was shut down");
