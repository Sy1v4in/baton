import { join } from "node:path";
import { type AgentStreamEvent, Output, run } from "@ai-hero/sandcastle";
import type { NewEvent } from "@baton/dispatcher-records";
import { z } from "zod";
import type { AgentJob, AgentOutcome, AgentRunner, Logger, RunSink } from "../dispatcher.ts";
import type { Harness, HarnessName, ToolCall } from "../harnesses/harness.ts";
import type { Rule, SandboxTarget } from "../rules.ts";
import { defaultSkillsPath, loadManifest } from "../skills.ts";
import { agentFor } from "./agents.ts";
import type { SandboxFactories } from "./sandboxes.ts";

const agentResultSchema = z.object({
  status: z.enum(["done", "blocked"]),
  summary: z.string().min(1),
});

export type SandcastleRunnerOptions = {
  /** Host checkout the agents work on. Each run's branch gets its own worktree under `.sandcastle/`. */
  repoPath: string;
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

  supports(rule: Rule, target: SandboxTarget): boolean {
    const harness = this.options.harnesses[rule.harness];
    const sandbox = this.options.sandboxes[target];
    return harness !== undefined && sandbox.harnesses.includes(harness.name) && (!harness.needsHostStaging || sandbox.hostStaging);
  }

  async run({ card, rule, target, branch, base, run: sink, promptArgs }: AgentJob, signal: AbortSignal): Promise<AgentOutcome> {
    const harness = this.options.harnesses[rule.harness];
    if (!harness) throw new Error(`harness "${rule.harness}" is not configured`);
    if (!this.supports(rule, target)) {
      const runsOn = (Object.keys(this.options.sandboxes) as SandboxTarget[]).filter((other) => this.supports(rule, other));
      throw new Error(`harness "${rule.harness}" is not supported in the ${target} sandbox (it runs on: ${runsOn.join(", ") || "none"})`);
    }
    const skillsPath = this.options.skillsPath ?? defaultSkillsPath();
    const skills = { pool: join(skillsPath, "pool"), names: await loadManifest(skillsPath, rule.role) };
    const sandboxTarget = this.options.sandboxes[target];
    // The transcript lands in the run's directory, out of the operator's own harness home.
    const prepared = await harness.prepare({
      rule,
      skills,
      checkout: { path: this.options.repoPath, baseRef: base },
      hostStaging: sandboxTarget.hostStaging,
      ...(sink ? { transcriptDir: sink.transcriptDir } : {}),
    });
    try {
      const sandbox = await sandboxTarget.create({ mounts: prepared.mounts, env: prepared.env });
      const stream = sink ? new StreamForwarder(sink, card.key, this.log, (line) => harness.parseRawLine(line)) : undefined;
      try {
        // The sandbox decides which of the harness's env it exports (cloud drops host paths).
        const agent = agentFor(prepared.launch, sandbox.agentEnv ?? {});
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
          branchStrategy: { type: "branch", branch, baseBranch: base },
          promptFile: rule.promptFile,
          // Prompt arguments are inert text in Sandcastle, so card content cannot inject shell commands.
          promptArgs: {
            CARD_KEY: card.key,
            CARD_TITLE: card.title,
            CARD_DESCRIPTION: card.description || "(no description)",
            ...promptArgs,
          },
          output: Output.object({ tag: "result", schema: agentResultSchema, maxRetries: 1 }),
          signal,
        });
        return { ...result.output, branch, commits: result.commits.map((commit) => commit.sha) };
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

/** The tools Sandcastle types in its own stream: the harness's calls to them are left out, so they are not recorded twice. */
const TYPED_BY_SANDCASTLE = new Set(["Bash", "WebSearch", "WebFetch", "Agent"]);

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
    return this.sink.runnerLog;
  }

  forward(event: AgentStreamEvent): void {
    this.append(agentEvent(event));
    if (event.type !== "raw") return;
    for (const { tool, text } of this.toolCallsIn(event.line)) {
      if (!TYPED_BY_SANDCASTLE.has(tool)) this.append({ kind: "tool", tool, text });
    }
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
