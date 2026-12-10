import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AgentStreamEvent, Output, run, type SandboxProvider } from "@ai-hero/sandcastle";
import type { NewEvent } from "@kanban-agents/dispatcher-records";
import { z } from "zod";
import type { BaseRef } from "./base.ts";
import { type AgentJob, type AgentOutcome, type AgentRunner, branchFor, type Logger, type RunSink } from "./dispatcher.ts";
import type { Harness, HarnessName, SandboxExtras, ToolCall } from "./harnesses/harness.ts";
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
  log?: Pick<Logger, "warn">;
};

/** Runs one card in a Sandcastle sandbox. The agent never sees board credentials: it only reports back. */
export class SandcastleRunner implements AgentRunner {
  private readonly options: SandcastleRunnerOptions;
  private readonly log: Pick<Logger, "warn">;

  constructor(options: SandcastleRunnerOptions) {
    this.options = options;
    this.log = options.log ?? console;
  }

  refreshBase(): Promise<void> {
    return this.options.base.refresh();
  }

  supports(rule: Rule, target: SandboxTarget): boolean {
    return this.options.harnesses[rule.harness]?.sandboxes.includes(target) ?? false;
  }

  async run({ card, rule, target, run: sink }: AgentJob, signal: AbortSignal): Promise<AgentOutcome> {
    const harness = this.options.harnesses[rule.harness];
    if (!harness) throw new Error(`harness "${rule.harness}" is not configured`);
    if (!this.supports(rule, target)) {
      throw new Error(`harness "${rule.harness}" is not supported in the ${target} sandbox (it runs on: ${harness.sandboxes.join(", ")})`);
    }
    const branch = branchFor(card.key);
    const skillsPath = this.options.skillsPath ?? defaultSkillsPath();
    const skills = { pool: join(skillsPath, "pool"), names: await loadManifest(skillsPath, rule.role) };
    // The transcript lands in the run's directory, out of the operator's own harness home.
    const prepared = await harness.prepare({
      rule,
      skills,
      checkout: { path: this.options.repoPath, baseRef: this.options.base.ref },
      ...(sink ? { transcriptDir: sink.transcriptDir } : {}),
    });
    try {
      const sandbox = await this.options.sandboxes[target]({ mounts: prepared.mounts, env: prepared.env });
      const stream = sink ? new StreamForwarder(sink, card.key, this.log, (line) => harness.parseRawLine(line)) : undefined;
      try {
        // The sandbox decides which of the harness's env it exports (cloud drops host paths).
        const sandboxEnv = sandbox.agentEnv ?? {};
        const agent = prepared.agent(sandboxEnv);
        // Every credential the harness hands the run is redacted from the records, even when the agent prints it.
        // The rest of the sandbox env (paths, model aliases, base URLs) stays readable.
        sink?.addSecrets(prepared.secrets);
        const runAgent = this.options.runAgent ?? run;
        const result = await runAgent({
          name: card.key,
          agent,
          sandbox: sandbox.provider,
          // Sandcastle logs into the run's directory and hands every stream event over to its timeline.
          ...(stream ? { logging: { type: "file", path: stream.logFile, onAgentStreamEvent: (event) => stream.forward(event) } } : {}),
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
        // The agent's events are on the timeline before the dispatcher records how the run ended.
        await stream?.settled();
        await sandbox.dispose?.();
      }
    } finally {
      await prepared.dispose();
    }
  }
}

/**
 * Turns Sandcastle's agent stream into agent events on the run's timeline. Sandcastle calls back synchronously
 * and swallows errors, so each event is appended without waiting (the run's handle keeps them in order) and a
 * failed write is only logged, once per run: the records are for the operator and never stop the agent.
 * Each raw line stays on the timeline, followed by the tool calls the harness finds in it that Sandcastle
 * leaves untyped.
 */
class StreamForwarder {
  private last: Promise<void> = Promise.resolve();
  private warned = false;
  private readonly sink: RunSink;
  private readonly cardKey: string;
  private readonly log: Pick<Logger, "warn">;
  private readonly toolCallsIn: (line: string) => ToolCall[];

  constructor(sink: RunSink, cardKey: string, log: Pick<Logger, "warn">, toolCallsIn: (line: string) => ToolCall[]) {
    this.sink = sink;
    this.cardKey = cardKey;
    this.log = log;
    this.toolCallsIn = toolCallsIn;
  }

  get logFile(): string {
    return this.sink.sandcastleLog;
  }

  forward(event: AgentStreamEvent): void {
    this.append(agentEvent(event));
    if (event.type !== "raw") return;
    for (const { tool, text } of this.toolCallsIn(event.line)) this.append({ kind: "tool", tool, text });
  }

  private append(event: Omit<NewEvent, "source">): void {
    this.last = this.sink.append({ source: "agent", ...event }).catch((error: unknown) => {
      if (this.warned) return;
      this.warned = true;
      this.log.warn(`${this.cardKey}: could not record the agent's events: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Resolves once every event forwarded so far is written (or failed). */
  settled(): Promise<void> {
    return this.last;
  }
}

function agentEvent(event: AgentStreamEvent): Omit<NewEvent, "source"> {
  switch (event.type) {
    case "text":
      return { kind: "text", text: event.message };
    case "toolCall":
      return { kind: "tool", tool: event.name, text: event.formattedArgs };
    case "raw":
      return { kind: "raw", text: event.line };
  }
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
