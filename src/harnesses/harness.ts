import type { AgentProvider } from "@ai-hero/sandcastle";
import type { Rule, SandboxTarget } from "../rules.ts";

/** The agent harnesses a rule can run on. */
export type HarnessName = "claude" | "pi";

export type SandboxMount = { hostPath: string; sandboxPath: string };
/** What a prepared run asks of the sandbox: host paths to mount and env for the agent. */
export type SandboxExtras = { mounts: SandboxMount[]; env: Record<string, string> };

/** One card's job, as the harness sees it: the rule, the role's skills, and the per-run host bearer. */
export type HarnessJob = {
  rule: Rule;
  /** The role's allowlisted skills and the pool they are copied from. */
  skills: { pool: string; names: string[] };
  /** Fresh credential the host fetched for this run; the harness decides where it goes. */
  bearer?: string;
};

/**
 * A run the harness staged on the host. The runner mounts and exports what it asks for, builds the agent
 * once the sandbox env is known, and disposes of the staging when the run is over, whatever its outcome.
 */
export type PreparedRun = SandboxExtras & {
  agent(env: Record<string, string>): AgentProvider;
  dispose(): Promise<void>;
};

/** The seam: everything harness-specific (config home, staged files, provider options) stays behind it. */
export type Harness = {
  name: HarnessName;
  /** Sandbox targets the harness can run on. */
  sandboxes: readonly SandboxTarget[];
  prepare(job: HarnessJob): Promise<PreparedRun>;
};

/** A harness before configuration: what startup needs to forward env, check leaks, and build it. */
export type HarnessModule = {
  name: HarnessName;
  /** Env keys forwarded to the sandbox for this harness only, never a global list. */
  envKeys: readonly string[];
  /** Parses the harness's own host-side settings; invalid values fail startup. */
  fromEnv(env: NodeJS.ProcessEnv): Harness;
};
