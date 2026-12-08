import { setTimeout as sleep } from "node:timers/promises";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Board } from "./board.ts";
import { GitHubBoard } from "./boards/github.ts";
import { LinearBoard } from "./boards/linear.ts";
import type { AppConfig } from "./config.ts";
import { loadConfig } from "./config.ts";
import { Dispatcher } from "./dispatcher.ts";
import { validateConfig } from "./rules.ts";
import { defaultSandboxes, SandcastleRunner } from "./runner.ts";
import { GitHubPublisher } from "./publisher.ts";

function buildBoard(config: AppConfig): Board {
  if (config.board.kind === "github") {
    return new GitHubBoard({
      ...config.board.github,
      // The unowned predicate follows the rules: only cards in a trigger state are dispatchable.
      triggerState: config.dispatcher.rules[0]?.trigger,
    });
  }
  return new LinearBoard(config.board.linear);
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
const board = buildBoard(config);
validateConfig(config.dispatcher, await board.states());

const runner = new SandcastleRunner({
  repoPath: config.repoPath,
  agentEnv: config.agentEnv,
  authTokenHelper: config.authTokenHelper,
  thinking: config.thinking,
  litellm: config.litellm,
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
const dispatcher = new Dispatcher(board, runner, config.dispatcher, publisher);

// First signal stops gracefully (agents report on their cards); a second one kills the process.
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => shutdown.abort());

const watched = config.dispatcher.rules.map((rule) => `"${rule.trigger}" -> ${rule.role}`).join(", ");
console.info(
  `Watching ${describeBoard(config)} (label "${config.dispatcher.label}") every ${config.pollIntervalMs / 1000}s: ${watched}`,
);
if (Object.keys(config.agentEnv).length === 0) {
  console.warn("No model credentials found in the environment: agents will not be able to reach a model.");
}

/** The dispatcher checks out agent branches into the repo, so a warm-up must start from a real worktree. */
async function assertWorktree(repoPath: string): Promise<void> {
  try {
    await stat(join(repoPath, ".git"));
  } catch {
    throw new Error(`REPO_PATH is not a git worktree (no .git inside): ${repoPath}`);
  }
}

while (!shutdown.signal.aborted) {
  await dispatcher.tick().catch((error: unknown) => console.error("Poll failed:", error));
  await sleep(config.pollIntervalMs, undefined, { signal: shutdown.signal }).catch(() => undefined);
}

console.info("Stopping running agents...");
await dispatcher.stopAll("the dispatcher was shut down");
