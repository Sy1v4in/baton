import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { DispatcherConfig, Rule } from "./rules.ts";
import { HARNESS_MODULES } from "./harnesses/index.ts";
import type { Harness, HarnessName } from "./harnesses/harness.ts";

const promptPath = (name: string) => fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));

/**
 * Model access is configured by whatever env vars the operator sets, forwarded to the sandbox as-is
 * for the *selected harness only*: an Anthropic key, an OpenRouter base URL plus key, or a LiteLLM
 * gateway with custom headers. Board and repository credentials are never in this set.
 */
export const harnessSchema = z.enum(["claude", "pi"], {
  error: (issue) => ({ message: `AGENT_HARNESS must be one of "claude", "pi", got "${String(issue.input)}"` }),
});

/** zod's ZodError message is a JSON dump of its issues; surface the first issue's message instead. */
function parseChoice<T>(schema: z.ZodType<T>, raw: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? `invalid value "${raw}"`);
  return parsed.data;
}
export const pollIntervalSchema = z.coerce
  .number({ error: () => ({ message: "POLL_INTERVAL_SECONDS must be a positive number" }) })
  .refine((seconds) => seconds > 0, { message: "POLL_INTERVAL_SECONDS must be a positive number" });

export type BoardConfig =
  | { kind: "linear"; linear: { apiKey: string; teamKey: string } }
  | { kind: "github"; github: { token: string; owner: string; repo: string; projectNumber: number; driverField: string } };

export type AppConfig = {
  board: BoardConfig;
  repoPath: string;
  pollIntervalMs: number;
  /** Model-access env for the selected harness only. */
  agentEnv: Record<string, string>;
  /** Optional host command whose stdout becomes the agent's `ANTHROPIC_AUTH_TOKEN`. */
  authTokenHelper?: string;
  /** The configured harness of every harness a rule runs on, each built from its own settings. */
  harnesses: Partial<Record<HarnessName, Harness>>;
  dispatcher: DispatcherConfig;
};

/** State names match the board's Status options: MEN case on Linear, the real (lower-cased) options on GitHub. */
function defaultRules(kind: "linear" | "github", model: string, harness: HarnessName): Rule[] {
  const names = kind === "linear" ? { claim: "In Progress", success: "In Review" } : { claim: "In progress", success: "In review" };
  const builder: Rule = {
    role: "builder",
    trigger: "Ready",
    claim: names.claim,
    success: names.success,
    failure: "Blocked",
    promptFile: promptPath("builder"),
    model,
    harness,
  };
  if (kind === "github") {
    // Spec cards implement the whole spec, task cards a single ticket; both delegate to the mounted skills.
    builder.promptByLabel = { spec: promptPath("spec"), task: promptPath("task") };
  }
  return [builder];
}

/**
 * The model-access env for the selected harness, plus a guard against foreign credentials: an env var
 * belonging to a *wired but unselected* harness (and not shared with the selected one) fails startup.
 */
function agentEnvFor(env: NodeJS.ProcessEnv, harness: HarnessName): Record<string, string> {
  const selected = HARNESS_MODULES[harness];
  const selectedKeys = new Set<string>(selected.envKeys);
  const foreign = Object.values(HARNESS_MODULES)
    .filter((module) => module.name !== harness)
    .flatMap((module) => module.envKeys)
    .filter((key) => !selectedKeys.has(key))
    .filter((key) => env[key] !== undefined);
  if (foreign.length > 0) {
    throw new Error(
      `AGENT_HARNESS=${harness} but environment has credentials for another harness: ${foreign.join(", ")}`,
    );
  }
  return Object.fromEntries(selected.envKeys.flatMap((key) => (env[key] ? [[key, env[key]] as const] : [])));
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

  const harness = parseChoice(harnessSchema, env.AGENT_HARNESS ?? "claude");
  const agentEnv = agentEnvFor(env, harness);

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
      ...common(env, "github", harness, agentEnv),
    };
  }
  return { board: linearBoard(env), ...common(env, "linear", harness, agentEnv) };
}

function linearBoard(env: NodeJS.ProcessEnv): BoardConfig {
  return { kind: "linear", linear: { apiKey: env.LINEAR_API_KEY as string, teamKey: env.LINEAR_TEAM_KEY ?? "MEN" } };
}

function common(env: NodeJS.ProcessEnv, kind: "linear" | "github", harness: HarnessName, agentEnv: Record<string, string>): Omit<AppConfig, "board"> {
  const rules = defaultRules(kind, env.AGENT_MODEL ?? "sonnet", harness);
  return {
    repoPath: env.REPO_PATH as string,
    pollIntervalMs: parseChoice(pollIntervalSchema, env.POLL_INTERVAL_SECONDS ?? "30") * 1000,
    agentEnv,
    authTokenHelper: env.ANTHROPIC_AUTH_TOKEN_HELPER || undefined,
    harnesses: harnessesFor(env, rules),
    dispatcher: {
      rules,
      label: env.AGENT_LABEL ?? (kind === "github" ? "ready-for-agent" : "agent"),
      cloudLabel: env.CLOUD_LABEL ?? "agent:cloud",
      maxConcurrent: positiveInt(env, "MAX_CONCURRENT", 2),
    },
  };
}

/** Builds only the harnesses the rules run on: each parses its own settings, so an invalid one fails startup. */
function harnessesFor(env: NodeJS.ProcessEnv, rules: Rule[]): Partial<Record<HarnessName, Harness>> {
  const names = [...new Set(rules.map((rule) => rule.harness))];
  return Object.fromEntries(names.map((name) => [name, HARNESS_MODULES[name].fromEnv(env)]));
}

function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback?: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback ?? Number.NaN;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer, got "${raw}"`);
  return value;
}
