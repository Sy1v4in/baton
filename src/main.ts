import { setTimeout as sleep } from "node:timers/promises";
import { LinearBoard } from "./boards/linear.ts";
import { loadConfig } from "./config.ts";
import { Dispatcher } from "./dispatcher.ts";
import { validateConfig } from "./rules.ts";
import { defaultSandboxes, SandcastleRunner } from "./runner.ts";

const config = loadConfig(process.env);
if (config.board.kind === "github") {
  throw new Error("BOARD=github: the GitHub board adapter is not implemented yet");
}
const board = new LinearBoard(config.board.linear);
validateConfig(config.dispatcher, await board.states());

const runner = new SandcastleRunner({ repoPath: config.repoPath, agentEnv: config.agentEnv, sandboxes: defaultSandboxes });
const dispatcher = new Dispatcher(board, runner, config.dispatcher);

// First signal stops gracefully (agents report on their cards); a second one kills the process.
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => shutdown.abort());

const watched = config.dispatcher.rules.map((rule) => `"${rule.trigger}" -> ${rule.role}`).join(", ");
console.info(
  `Watching Linear team ${config.board.linear.teamKey} (label "${config.dispatcher.label}") every ${config.pollIntervalMs / 1000}s: ${watched}`,
);
if (Object.keys(config.agentEnv).length === 0) {
  console.warn("No model credentials found in the environment: agents will not be able to reach a model.");
}

while (!shutdown.signal.aborted) {
  await dispatcher.tick().catch((error: unknown) => console.error("Poll failed:", error));
  await sleep(config.pollIntervalMs, undefined, { signal: shutdown.signal }).catch(() => undefined);
}

console.info("Stopping running agents...");
await dispatcher.stopAll("the dispatcher was shut down");
