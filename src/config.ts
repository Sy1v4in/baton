import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { DispatcherConfig, Rule } from "./rules.ts";
import { HARNESSES } from "./harnesses.ts";
import type { HarnessName } from "./harnesses/harness.ts";

const promptPath = (name: string) => fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));

/**
 * Model access is configured by whatever env vars the operator sets, forwarded to the sandbox as-is
 * for the *selected harness only*: an Anthropic key, an OpenRouter base URL plus key, or a LiteLLM
 * gateway with custom headers. Board and repository credentials are never in this set.
 */
export const harnessSchema = z.enum(["claude", "pi"], {
  error: (issue) => ({ message: `AGENT_HARNESS must be one of "claude", "pi", got "${String(issue.input)}"` }),
});
export const thinkingSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh"], {
  error: (issue) => ({ message: `AGENT_THINKING must be one of off|minimal|low|medium|high|xhigh, got "${String(issue.input)}"` }),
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

/** The litellm provider wiring for harnesses with a litellm seed (pi). Host-side only: it is
 *  materialised into the sandbox's models.json at staging time, never forwarded as env. */
export type LiteLLMConfig = {
  baseUrl: string;
  /** The virtual key sent as the x-litellm-api-key header. */
  apiKey?: string;
  headers?: Record<string, string>;
};

export type AppConfig = {
  board: BoardConfig;
  repoPath: string;
  pollIntervalMs: number;
  /** Model-access env for the selected harness only. */
  agentEnv: Record<string, string>;
  /** Optional host command whose stdout becomes the agent's `ANTHROPIC_AUTH_TOKEN`. */
  authTokenHelper?: string;
  /** Reasoning level passed to harnesses that accept one (pi). */
  thinking: z.infer<typeof thinkingSchema>;
  /** litellm provider wiring, read from LITELLM_* (falling back on the gateway ANTHROPIC_*). */
  litellm?: LiteLLMConfig;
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
  const selected = HARNESSES[harness];
  const selectedKeys = new Set<string>(selected.envKeys);
  const foreign = Object.entries(HARNESSES)
    .filter(([name]) => name !== harness)
    .flatMap(([, descriptor]) => descriptor.envKeys)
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
  const thinking = parseChoice(thinkingSchema, env.AGENT_THINKING ?? "off");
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
      ...common(env, "github", harness, thinking, agentEnv),
    };
  }
  return { board: linearBoard(env), ...common(env, "linear", harness, thinking, agentEnv) };
}

function litellmConfig(env: NodeJS.ProcessEnv): LiteLLMConfig | undefined {
  const baseUrl = env.LITELLM_BASE_URL ?? env.ANTHROPIC_BASE_URL;
  if (!baseUrl) return undefined;
  // The gateway header chain: explicit JSON, else the Claude-style header (x-litellm-api-key: Bearer …),
  // else a bare virtual key. The sandbox seeds reuse whatever the claude path forwards today.
  const headers =
    (env.LITELLM_HEADERS ? parseJsonHeaders(env.LITELLM_HEADERS) : undefined) ??
    (env.ANTHROPIC_CUSTOM_HEADERS ? parseCustomHeaders(env.ANTHROPIC_CUSTOM_HEADERS) : undefined) ??
    (env.LITELLM_API_KEY ? { "x-litellm-api-key": env.LITELLM_API_KEY } : undefined);
  const apiKey = env.LITELLM_API_KEY ?? Object.values(headers ?? {})[0];
  return { baseUrl, apiKey, headers };
}

function parseJsonHeaders(raw: string): Record<string, string> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") return parsed as Record<string, string>;
  } catch {
    return undefined;
  }
  return undefined;
}

/** Claude Code's custom headers: space-separated `Name: value` pairs, values may contain spaces. */
function parseCustomHeaders(raw: string): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  const pair = /([A-Za-z0-9-]+)\s*:\s*([^:]*?)(?=\s+[A-Za-z0-9-]+\s*:|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pair.exec(raw)) !== null) {
    const value = match[2]!.trim();
    if (value) headers[match[1]!] = value;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function linearBoard(env: NodeJS.ProcessEnv): BoardConfig {
  return { kind: "linear", linear: { apiKey: env.LINEAR_API_KEY as string, teamKey: env.LINEAR_TEAM_KEY ?? "MEN" } };
}

function common(env: NodeJS.ProcessEnv, kind: "linear" | "github", harness: HarnessName, thinking: z.infer<typeof thinkingSchema>, agentEnv: Record<string, string>): Omit<AppConfig, "board"> {
  return {
    repoPath: env.REPO_PATH as string,
    pollIntervalMs: parseChoice(pollIntervalSchema, env.POLL_INTERVAL_SECONDS ?? "30") * 1000,
    agentEnv,
    authTokenHelper: env.ANTHROPIC_AUTH_TOKEN_HELPER || undefined,
    thinking,
    litellm: litellmConfig(env),
    dispatcher: {
      rules: defaultRules(kind, env.AGENT_MODEL ?? "sonnet", harness),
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
