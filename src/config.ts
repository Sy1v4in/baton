import { fileURLToPath } from "node:url";
import type { DispatcherConfig, Rule } from "./rules.ts";

const promptPath = (name: string) => fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));

/**
 * Model access is configured by whatever Claude Code env vars the operator sets and forwarded to the
 * sandbox as-is: an Anthropic key, an OpenRouter base URL plus key, or a LiteLLM gateway with custom
 * headers. Board and repository credentials are never in this set.
 */
const AGENT_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

/**
 * A host-side command whose stdout becomes the sandbox's `ANTHROPIC_AUTH_TOKEN`, refreshed at every
 * run. For gateways that need a short-lived bearer token (e.g. behind an IAP) which cannot be stored
 * in the repo or forwarded by the sandbox itself.
 */
const AUTH_TOKEN_HELPER_ENV = "ANTHROPIC_AUTH_TOKEN_HELPER";

export type BoardConfig =
  | { kind: "linear"; linear: { apiKey: string; teamKey: string } }
  | { kind: "github"; github: { token: string; owner: string; repo: string; projectNumber: number; driverField: string } };

export type AppConfig = {
  board: BoardConfig;
  repoPath: string;
  pollIntervalMs: number;
  agentEnv: Record<string, string>;
  /** Optional host command whose stdout becomes the agent's `ANTHROPIC_AUTH_TOKEN`. */
  authTokenHelper?: string;
  dispatcher: DispatcherConfig;
};

/** State names match the board's Status options: MEN case on Linear, the real (lower-cased) options on GitHub. */
function defaultRules(kind: "linear" | "github", model: string): Rule[] {
  const names = kind === "linear" ? { claim: "In Progress", success: "In Review" } : { claim: "In progress", success: "In review" };
  const builder: Rule = {
    role: "builder",
    trigger: "Ready",
    claim: names.claim,
    success: names.success,
    failure: "Blocked",
    promptFile: promptPath("builder"),
    model,
  };
  if (kind === "github") {
    // Spec cards implement the whole spec, task cards a single ticket; both delegate to the mounted skills.
    builder.promptByLabel = { spec: promptPath("spec"), task: promptPath("task") };
  }
  return [builder];
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const kind = (env.BOARD ?? "linear") as string;
  if (kind !== "linear" && kind !== "github") throw new Error(`BOARD must be "linear" or "github", got "${kind}"`);

  const boardKeys =
    kind === "linear"
      ? ["LINEAR_API_KEY"]
      : ["GITHUB_TOKEN", "GITHUB_OWNER", "GITHUB_REPO", "GITHUB_PROJECT_NUMBER"];
  const missing = [...boardKeys, "REPO_PATH"].filter((key) => !env[key]);
  if (missing.length > 0) throw new Error(`Missing required environment variables: ${missing.join(", ")}`);

  if (kind === "github") {
    const projectNumber = positiveInt(env, "GITHUB_PROJECT_NUMBER");
    return {
      board: {
        kind: "github",
        github: {
          token: env.GITHUB_TOKEN as string,
          owner: env.GITHUB_OWNER as string,
          repo: env.GITHUB_REPO as string,
          projectNumber,
          driverField: env.GITHUB_DRIVER_FIELD ?? "Driver",
        },
      },
      ...common(env, "github"),
    };
  }
  return { board: linearBoard(env), ...common(env, "linear") };
}

function linearBoard(env: NodeJS.ProcessEnv): BoardConfig {
  return { kind: "linear", linear: { apiKey: env.LINEAR_API_KEY as string, teamKey: env.LINEAR_TEAM_KEY ?? "MEN" } };
}

function common(env: NodeJS.ProcessEnv, kind: "linear" | "github") {
  const agentEnv = Object.fromEntries(
    AGENT_ENV_KEYS.flatMap((key) => (env[key] ? [[key, env[key]] as const] : [])),
  );
  return {
    repoPath: env.REPO_PATH as string,
    pollIntervalMs: positiveNumber(env, "POLL_INTERVAL_SECONDS", 30) * 1000,
    agentEnv,
    authTokenHelper: env[AUTH_TOKEN_HELPER_ENV] || undefined,
    dispatcher: {
      rules: defaultRules(kind, env.AGENT_MODEL ?? "sonnet"),
      label: env.AGENT_LABEL ?? (kind === "github" ? "ready-for-agent" : "agent"),
      cloudLabel: env.CLOUD_LABEL ?? "agent:cloud",
      maxConcurrent: positiveInt(env, "MAX_CONCURRENT", 2),
    },
  };
}

function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback?: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback ?? Number.NaN;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer, got "${raw}"`);
  return value;
}

function positiveNumber(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be a positive number, got "${raw}"`);
  return value;
}
