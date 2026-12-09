import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Output, run, type SandboxProvider } from "@ai-hero/sandcastle";
import { z } from "zod";
import type { BaseRef } from "./base.ts";
import type { AgentJob, AgentOutcome, AgentRunner } from "./dispatcher.ts";
import type { Harness, HarnessName, SandboxExtras } from "./harnesses/harness.ts";
import type { Rule, SandboxTarget } from "./rules.ts";
import { defaultSkillsPath, loadManifest } from "./skills.ts";

const agentResultSchema = z.object({
  status: z.enum(["done", "blocked"]),
  summary: z.string().min(1),
  /** The branch holding the work when it is not the default agent/<card-key> (a spec's integration branch). */
  branch: z.string().min(1).optional(),
});

/** What one run needs from a sandbox target: the provider, extra agent env, and cleanup once the run is over. */
export type PreparedSandbox = {
  provider: SandboxProvider;
  agentEnv?: Record<string, string>;
  dispose?: () => Promise<void>;
};

/** The prompt for a card: the one mapped to one of its labels, else the rule's default. */
export function promptFor(rule: Rule, labels: string[]): string {
  for (const label of labels) {
    const file = rule.promptByLabel?.[label];
    if (file) return file;
  }
  return rule.promptFile;
}

export type SandboxFactories = Record<SandboxTarget, (extras: SandboxExtras) => Promise<PreparedSandbox>>;

export type SandcastleRunnerOptions = {
  /** Host checkout the agents work on. Each card gets its own branch and worktree under `.sandcastle/`. */
  repoPath: string;
  /** The ref a card's branch forks from when it does not exist yet. */
  base: BaseRef;
  /** The configured harnesses, keyed by the name a rule refers to. Each one knows how to reach the model. */
  harnesses: Partial<Record<HarnessName, Harness>>;
  sandboxes: SandboxFactories;
  /** Root of the vendored skills pool and role manifests. Resolved relative to the package by default. */
  skillsPath?: string;
  /** Sandcastle's run, injectable so tests can observe what the runner hands it. */
  runAgent?: typeof run;
};

/** Runs one card in a Sandcastle sandbox. The agent never sees board credentials: it only reports back. */
export class SandcastleRunner implements AgentRunner {
  private readonly options: SandcastleRunnerOptions;

  constructor(options: SandcastleRunnerOptions) {
    this.options = options;
  }

  refreshBase(): Promise<void> {
    return this.options.base.refresh();
  }

  async run({ card, rule, target }: AgentJob, signal: AbortSignal): Promise<AgentOutcome> {
    const harness = this.options.harnesses[rule.harness];
    if (!harness) throw new Error(`harness "${rule.harness}" is not configured`);
    if (!harness.sandboxes.includes(target)) {
      throw new Error(`harness "${rule.harness}" is not supported in the ${target} sandbox (it runs on: ${harness.sandboxes.join(", ")})`);
    }
    const branch = branchFor(card.key);
    const skillsPath = this.options.skillsPath ?? defaultSkillsPath();
    const skills = { pool: join(skillsPath, "pool"), names: await loadManifest(skillsPath, rule.role) };
    const prepared = await harness.prepare({ rule, skills });
    try {
      const sandbox = await this.options.sandboxes[target]({ mounts: prepared.mounts, env: prepared.env });
      try {
        const runAgent = this.options.runAgent ?? run;
        const result = await runAgent({
          name: card.key,
          // The sandbox decides which of the harness's env it exports (cloud drops host paths).
          agent: prepared.agent(sandbox.agentEnv ?? {}),
          sandbox: sandbox.provider,
          cwd: this.options.repoPath,
          // An existing branch keeps its history: Sandcastle only uses the base to create a new one.
          branchStrategy: { type: "branch", branch, baseBranch: this.options.base.ref },
          promptFile: promptFor(rule, card.labels),
          // Prompt arguments are inert text in Sandcastle, so card content cannot inject shell commands.
          promptArgs: {
            CARD_KEY: card.key,
            CARD_TITLE: card.title,
            CARD_DESCRIPTION: card.description || "(no description)",
          },
          output: Output.object({ tag: "result", schema: agentResultSchema, maxRetries: 1 }),
          signal,
        });
        // The agent may report the branch its work lives on (a spec's integration branch);
        // otherwise the default agent/<card-key> is where the host publishes from.
        const publishBranch = result.output.branch ?? branch;
        return { ...result.output, branch: publishBranch, commits: result.commits.map((commit) => commit.sha) };
      } finally {
        await sandbox.dispose?.();
      }
    } finally {
      await prepared.dispose();
    }
  }
}

export function branchFor(cardKey: string): string {
  return `agent/${cardKey.toLowerCase()}`;
}

export const defaultSandboxes: SandboxFactories = {
  local: async (extras: SandboxExtras) => {
    // Claude Code writes to /tmp/claude-<uid> unless told otherwise, and native sandboxes keep /tmp
    // read-only, so each run gets its own writable temp dir. Mounts must use the resolved host path.
    const tmp = await realpath(await mkdtemp(join(tmpdir(), "kanban-agent-")));
    const mounts = [{ hostPath: tmp, sandboxPath: tmp }, ...extras.mounts];
    const provider =
      process.platform === "darwin"
        ? (await import("@ai-hero/sandcastle/sandboxes/seatbelt")).seatbelt({ mounts })
        : (await import("@ai-hero/sandcastle/sandboxes/bwrap")).bwrap({ mounts });
    return {
      provider,
      agentEnv: { CLAUDE_CODE_TMPDIR: tmp, ...extras.env },
      dispose: () => rm(tmp, { recursive: true, force: true }),
    };
  },
  cloud: async () => {
    // The cloud sandbox cannot mount host paths, so staged skills (extras) are ignored.
    const { e2b } = await import("@ai-hero/sandcastle/sandboxes/e2b");
    return { provider: e2b({ template: "claude" }) };
  },
};
