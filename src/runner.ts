import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCode, Output, run, type SandboxProvider } from "@ai-hero/sandcastle";
import { z } from "zod";
import type { AgentJob, AgentOutcome, AgentRunner } from "./dispatcher.ts";
import type { SandboxTarget } from "./rules.ts";

const agentResultSchema = z.object({
  status: z.enum(["done", "blocked"]),
  summary: z.string().min(1),
});

/** What one run needs from a sandbox target: the provider, extra agent env, and cleanup once the run is over. */
export type PreparedSandbox = {
  provider: SandboxProvider;
  agentEnv?: Record<string, string>;
  dispose?: () => Promise<void>;
};

export type SandboxFactories = Record<SandboxTarget, () => Promise<PreparedSandbox>>;

export type SandcastleRunnerOptions = {
  /** Host checkout the agents work on. Each card gets its own branch and worktree under `.sandcastle/`. */
  repoPath: string;
  /** Model credentials and gateway settings. Sandboxes hide `~/.claude`, so they must be passed explicitly. */
  agentEnv: Record<string, string>;
  sandboxes: SandboxFactories;
};

/** Runs one card in a Sandcastle sandbox. The agent never sees board credentials: it only reports back. */
export class SandcastleRunner implements AgentRunner {
  private readonly options: SandcastleRunnerOptions;

  constructor(options: SandcastleRunnerOptions) {
    this.options = options;
  }

  async run({ card, rule, target }: AgentJob, signal: AbortSignal): Promise<AgentOutcome> {
    const branch = branchFor(card.key);
    const sandbox = await this.options.sandboxes[target]();
    try {
      const result = await run({
        name: card.key,
        agent: claudeCode(rule.model, { env: { ...this.options.agentEnv, ...sandbox.agentEnv } }),
        sandbox: sandbox.provider,
        cwd: this.options.repoPath,
        branchStrategy: { type: "branch", branch },
        promptFile: rule.promptFile,
        // Prompt arguments are inert text in Sandcastle, so card content cannot inject shell commands.
        promptArgs: {
          CARD_KEY: card.key,
          CARD_TITLE: card.title,
          CARD_DESCRIPTION: card.description || "(no description)",
        },
        output: Output.object({ tag: "result", schema: agentResultSchema, maxRetries: 1 }),
        signal,
      });
      return { ...result.output, branch, commits: result.commits.map((commit) => commit.sha) };
    } finally {
      await sandbox.dispose?.();
    }
  }
}

export function branchFor(cardKey: string): string {
  return `agent/${cardKey.toLowerCase()}`;
}

export const defaultSandboxes: SandboxFactories = {
  local: async () => {
    // Claude Code writes to /tmp/claude-<uid> unless told otherwise, and native sandboxes keep /tmp
    // read-only, so each run gets its own writable temp dir. Mounts must use the resolved host path.
    const tmp = await realpath(await mkdtemp(join(tmpdir(), "kanban-agent-")));
    const mounts = [{ hostPath: tmp, sandboxPath: tmp }];
    const provider =
      process.platform === "darwin"
        ? (await import("@ai-hero/sandcastle/sandboxes/seatbelt")).seatbelt({ mounts })
        : (await import("@ai-hero/sandcastle/sandboxes/bwrap")).bwrap({ mounts });
    return {
      provider,
      agentEnv: { CLAUDE_CODE_TMPDIR: tmp },
      dispose: () => rm(tmp, { recursive: true, force: true }),
    };
  },
  cloud: async () => {
    const { e2b } = await import("@ai-hero/sandcastle/sandboxes/e2b");
    return { provider: e2b({ template: "claude" }) };
  },
};
