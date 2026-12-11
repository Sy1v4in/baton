import type { ModelAccess } from "../model-access.ts";
import type { Rule } from "../rules.ts";
import type { ClaudeLaunch } from "./claude/index.ts";
import type { PiLaunch } from "./pi/index.ts";

/** The agent harnesses a rule can run on. */
export type HarnessName = "claude" | "pi";

/** A host path the sandbox exposes; `readonly` mounts cannot be written from inside. */
export type SandboxMount = { hostPath: string; sandboxPath: string; readonly?: boolean };
/** What a prepared run asks of the sandbox: host paths to mount and env for the agent. */
export type SandboxExtras = { mounts: SandboxMount[]; env: Record<string, string> };

/** One card's job, as the harness sees it: the rule and the role's skills. */
export type HarnessJob = {
  rule: Rule;
  /** The role's allowlisted skills and the pool they are copied from. */
  skills: { pool: string; names: string[] };
  /** The host checkout the run's worktree is created in, and the ref the worktree forks from (ADR 0005). */
  checkout: { path: string; baseRef: string };
  /**
   * The host directory the harness's session store captures the run's transcript into, instead of the
   * operator's own harness home. Absent when the run is not recorded: the store keeps its default then.
   */
  transcriptDir?: string;
  /**
   * Whether the sandbox mounts the host paths the harness stages and exports the env pointing at them (local does,
   * cloud does not). Without it, a harness stages nothing and its agent keeps its default config home.
   */
  hostStaging: boolean;
};

/** Where the agent's session store sits in the sandbox, and where the run captures it on the host. An absent side keeps the store's default. */
export type SessionStore = { sandboxDir?: string; hostDir?: string };

/**
 * The agent a run starts, as its harness resolved it (ADR 0010): the model id its CLI receives, the env it always
 * gets, which wins over whatever the sandbox exports, and its session store. One variant per harness, holding only
 * options of the agent's CLI, never how they were decided.
 */
export type AgentLaunch = ClaudeLaunch | PiLaunch;

/**
 * A run the harness staged on the host. The runner mounts and exports what it asks for, starts the agent it
 * resolved, and disposes of the staging when the run is over, whatever its outcome.
 */
export type PreparedRun = SandboxExtras & {
  /**
   * The credential values the run hands the sandbox, wherever they go (env or staged config files): the records
   * redact exactly these, so every credential the harness injects must be in it, and nothing else of its env.
   */
  secrets: string[];
  launch: AgentLaunch;
  dispose(): Promise<void>;
};

/** A tool the agent called, as the timeline shows it: `Read(src/main.ts)`. */
export type ToolCall = { tool: string; text: string };

/**
 * The seam: everything harness-specific (config home, staged files, CLI options, how the model is reached, the
 * format of its output) stays behind it. A harness holds its model access and resolves the per-run credential itself.
 */
export type Harness = {
  name: HarnessName;
  /**
   * Whether the harness only runs in a sandbox that mounts what it stages (`hostStaging`): pi's extensions live in its
   * staged config home. Asked before the claim, with the sandbox target's own facts.
   */
  needsHostStaging: boolean;
  prepare(job: HarnessJob): Promise<PreparedRun>;
  /**
   * Every call to one of the agent's built-in tools in one raw line of its output, as the timeline shows it: only the
   * harness knows its output format. Never throws: a line it does not understand holds no tool call.
   */
  parseRawLine(line: string): ToolCall[];
};

/** A harness before configuration. */
export type HarnessModule = {
  name: HarnessName;
  /** Parses the harness's own host-side settings and refuses a gateway it cannot reach; both fail startup. */
  fromEnv(env: NodeJS.ProcessEnv, access: ModelAccess): Harness;
};
