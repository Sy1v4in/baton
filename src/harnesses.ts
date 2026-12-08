import type { AgentProvider } from "@ai-hero/sandcastle";
import { claudeCode, pi } from "@ai-hero/sandcastle";

/** The agent harnesses a rule can run on. Wired ones are enforceable; the rest are documented limits. */
export type Harness = "claude" | "pi";

export type HarnessStatus = "active" | "documented-limitation";

/** One harness: everything the runner and the config layer need, with nothing Claude-specific leaking past it. */
export type HarnessDescriptor = {
  /** Sandcastle provider factory, e.g. claudeCode | pi. Options are harness-specific and widened. */
  provider: (model: string, options: Record<string, unknown>) => AgentProvider;
  /** Env keys forwarded to the sandbox for *this* harness only — never a global list. */
  envKeys: readonly string[];
  /** Staging: the env pointing harnesses at their config home, its value for a staging root,
   *  and where the staged skills live under that config dir. */
  skills: {
    configEnv: string;
    configDir: (root: string) => string;
    skillsDir: (configDir: string) => string;
  };
  /** Session capture: which Sandcastle session-storage field overrides the transcripts dir under the
   *  config dir. claude stores per-project transcripts, pi per-session. */
  sessionStorage: {
    field: "sandboxProjectsDir" | "sandboxSessionsDir";
    dir: (configDir: string) => string;
  };
  /** Capture must stay on for every harness: Sandcastle resumes the session on output retries. */
  captureSessions: boolean;
  /** Only claude parses usage back from the captured transcript; others leave usage to the stream. */
  parseUsage: boolean;
  /** Whether the provider accepts a `thinking` reasoning level. */
  thinking: boolean;
  /** Vendored extension packages staged into the harness's extension home (pi auto-loads
   *  <agentDir>/extensions/); absent on harnesses with no extension system (claude). */
  extensions?: {
    dir: (configDir: string) => string;
    entries: readonly string[];
  };
  /** Which config seeds the harness needs (pi's litellm provider reads models.json, not env). */
  seeds?: "litellm";
  status: HarnessStatus;
};

/** Model-access env the Claude Code CLI understands. */
const CLAUDE_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

/**
 * pi reads provider credentials from env vars per provider: the anthropic-compatible set (without
 * Claude's macros) plus OpenRouter, whose key is the env-only credential available here. Note the
 * leak check: a key wired here but absent from the selected harness fails startup, by design.
 */
const PI_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "OPENROUTER_API_KEY",
] as const;

/** The seam, checked against the descriptor: cross-harness leakage (wrong envKeys, wrong session
 *  field) is a type error, and every consumer sees the same HarnessDescriptor shape. */
export const HARNESSES: Record<Harness, HarnessDescriptor> = {
  claude: {
    provider: claudeCode,
    envKeys: CLAUDE_ENV_KEYS,
    skills: {
      configEnv: "CLAUDE_CONFIG_DIR",
      configDir: (root) => `${root}/.claude`,
      skillsDir: (configDir) => `${configDir}/skills`,
    },
    sessionStorage: { field: "sandboxProjectsDir", dir: (configDir) => `${configDir}/projects` },
    captureSessions: true,
    parseUsage: true,
    thinking: false,
    status: "active",
  },
  pi: {
    provider: pi,
    envKeys: PI_ENV_KEYS,
    skills: {
      configEnv: "PI_CODING_AGENT_DIR",
      configDir: (root) => root,
      skillsDir: (configDir) => `${configDir}/skills`,
    },
    // pi writes sessions under <agentDir>/sessions; the sandcastle override mirrors that.
    sessionStorage: { field: "sandboxSessionsDir", dir: (configDir) => `${configDir}/sessions` },
    captureSessions: true,
    parseUsage: false,
    thinking: true,
    extensions: {
      dir: (configDir) => `${configDir}/extensions`,
      entries: ["pi-provider-litellm", "pi-subagents"],
    },
    seeds: "litellm",
    status: "active",
  },
} satisfies Record<Harness, HarnessDescriptor>;
