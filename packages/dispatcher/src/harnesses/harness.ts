import type { AgentProvider } from "@ai-hero/sandcastle";
import type { ModelAccess } from "../model-access.ts";
import type { Rule, SandboxTarget } from "../rules.ts";

/** The agent harnesses a rule can run on. */
export type HarnessName = "claude" | "pi";

export type SandboxMount = { hostPath: string; sandboxPath: string };
/** What a prepared run asks of the sandbox: host paths to mount and env for the agent. */
export type SandboxExtras = { mounts: SandboxMount[]; env: Record<string, string> };

/** One card's job, as the harness sees it: the rule and the role's skills. */
export type HarnessJob = {
  rule: Rule;
  /** The role's allowlisted skills and the pool they are copied from. */
  skills: { pool: string; names: string[] };
};

/**
 * A run the harness staged on the host. The runner mounts and exports what it asks for, builds the agent
 * once the sandbox env is known, and disposes of the staging when the run is over, whatever its outcome.
 */
export type PreparedRun = SandboxExtras & {
  /**
   * The credential values the run hands the sandbox, wherever they go (env or staged config files), so the
   * records can redact them: the env alone misses a credential written to a file.
   */
  secrets: string[];
  agent(env: Record<string, string>): AgentProvider;
  dispose(): Promise<void>;
};

/**
 * The seam: everything harness-specific (config home, staged files, provider options, how the model is
 * reached) stays behind it. A harness holds its model access and resolves the per-run credential itself.
 */
export type Harness = {
  name: HarnessName;
  /** Sandbox targets the harness can run on. */
  sandboxes: readonly SandboxTarget[];
  prepare(job: HarnessJob): Promise<PreparedRun>;
};

/** A harness before configuration. */
export type HarnessModule = {
  name: HarnessName;
  /** Parses the harness's own host-side settings and refuses a gateway it cannot reach; both fail startup. */
  fromEnv(env: NodeJS.ProcessEnv, access: ModelAccess): Harness;
};
