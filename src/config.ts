import { fileURLToPath } from "node:url";
import type { DispatcherConfig, Rule } from "./rules.ts";

const promptPath = (name: string) => fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));

/** Forwarded to the agent when set. Covers Anthropic API keys, Claude subscriptions and a LiteLLM gateway. */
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

export type AppConfig = {
  linear: { apiKey: string; teamKey: string };
  repoPath: string;
  pollIntervalMs: number;
  agentEnv: Record<string, string>;
  dispatcher: DispatcherConfig;
};

/** State names match the Menu Platform (MEN) workflow. */
function defaultRules(model: string): Rule[] {
  return [
    {
      role: "builder",
      trigger: "Ready",
      claim: "In Progress",
      success: "In Review",
      failure: "Blocked",
      promptFile: promptPath("builder"),
      model,
    },
  ];
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const missing = ["LINEAR_API_KEY", "REPO_PATH"].filter((key) => !env[key]);
  if (missing.length > 0) throw new Error(`Missing required environment variables: ${missing.join(", ")}`);

  const agentEnv = Object.fromEntries(
    AGENT_ENV_KEYS.flatMap((key) => (env[key] ? [[key, env[key]] as const] : [])),
  );

  return {
    linear: { apiKey: env.LINEAR_API_KEY as string, teamKey: env.LINEAR_TEAM_KEY ?? "MEN" },
    repoPath: env.REPO_PATH as string,
    pollIntervalMs: positiveNumber(env, "POLL_INTERVAL_SECONDS", 30) * 1000,
    agentEnv,
    dispatcher: {
      rules: defaultRules(env.AGENT_MODEL ?? "sonnet"),
      label: env.AGENT_LABEL ?? "agent",
      cloudLabel: env.CLOUD_LABEL ?? "agent:cloud",
      maxConcurrent: positiveNumber(env, "MAX_CONCURRENT", 2),
    },
  };
}

function positiveNumber(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} must be a positive number, got "${raw}"`);
  return value;
}
