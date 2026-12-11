import { setTimeout as sleep } from "node:timers/promises";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { RecordsWriter } from "@baton/dispatcher-records";
import { remoteBase } from "./base.ts";
import { loadConfig } from "./config.ts";
import { Dispatcher } from "./dispatcher.ts";
import { integrationBranches } from "./integration.ts";
import { networkFailure } from "./network.ts";
import { openPublishing } from "./publisher.ts";
import { validateConfig } from "./rules.ts";
import { SandcastleRunner } from "./sandcastle/runner.ts";
import { defaultSandboxes } from "./sandcastle/sandboxes.ts";

const config = loadConfig(process.env);
await assertWorktree(config.repoPath);
const { board, repository } = await config.board.open(config.repoPath);
const publishing = await openPublishing({
  repoPath: config.repoPath,
  githubToken: config.githubToken,
  cardReference: config.board.cardReference,
});
const base = remoteBase(config.repoPath, config.baseBranch);
// Sub-cards integrate on the same remote their spec's pull request is opened on: no publishing, no integration branch.
const integration = publishing.publisher ? integrationBranches({ repoPath: config.repoPath, base: base.ref }) : undefined;

const runner = new SandcastleRunner({
  repoPath: config.repoPath,
  harnesses: config.harnesses,
  sandboxes: defaultSandboxes,
});
const dispatcher = new Dispatcher(board, runner, config.dispatcher, {
  base,
  records: new RecordsWriter({ dir: config.recordsDir, secrets: config.secrets }),
  boardId: config.board.id,
  repositories: [repository],
  pollIntervalMs: config.pollIntervalMs,
  dashboardUrl: config.dashboardUrl,
  publisher: publishing.publisher,
  integration,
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
  `Watching ${config.board.description} (label "${config.board.labels.delegated}") every ${config.pollIntervalMs / 1000}s: ${watched}`,
);
console.info(publishing.description);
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
