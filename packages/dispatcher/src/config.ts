import { fileURLToPath } from "node:url";
import { defaultRecordsDir } from "@baton/dispatcher-records";
import { z } from "zod";
import type { DispatcherConfig, Rule } from "./rules.ts";
import { BOARD_MODULES } from "./boards/index.ts";
import type { BoardName, ConfiguredBoard } from "./boards/module.ts";
import { positiveInt } from "./env.ts";
import { HARNESS_MODULES } from "./harnesses/index.ts";
import type { Harness, HarnessName } from "./harnesses/harness.ts";
import { accessSecrets, type ModelAccess, modelAccessFromEnv } from "./model-access.ts";

const promptPath = (name: string) => fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));

const boardNames = Object.keys(BOARD_MODULES) as [BoardName, ...BoardName[]];
export const boardSchema = z.enum(boardNames, {
  error: (issue) => ({ message: `BOARD must be one of ${boardNames.map((name) => `"${name}"`).join(", ")}, got "${String(issue.input)}"` }),
});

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

export type AppConfig = {
  board: ConfiguredBoard;
  repoPath: string;
  /** Branch of `origin` that new agent branches fork from, fetched before agents start. */
  baseBranch: string;
  pollIntervalMs: number;
  /** Where the dispatcher records its runs (`RECORDS_DIR`), outside any repository by default. */
  recordsDir: string;
  /** The dashboard's base URL (`DASHBOARD_URL`); comments link to runs only when it is set. */
  dashboardUrl?: string;
  /**
   * The credential publishing uses when the checkout's origin is on GitHub (`GITHUB_TOKEN`), whatever the board;
   * the GitHub board reads the same variable. Unset, finished work is not published.
   */
  githubToken?: string;
  /**
   * The gateway credential, which the records redact from every run. A run adds what only it knows (the
   * per-run bearer, its sandbox env).
   */
  secrets: string[];
  /** The configured harness of every harness a rule runs on, each holding the model access it translates. */
  harnesses: Partial<Record<HarnessName, Harness>>;
  dispatcher: DispatcherConfig;
};

function defaultRules(states: ConfiguredBoard["defaults"], model: string, harness: HarnessName): Rule[] {
  const builder: Rule = {
    role: "builder",
    trigger: "Ready",
    claim: states.claim,
    success: states.success,
    failure: "Blocked",
    promptFile: promptPath("builder"),
    // Spec cards implement the whole spec, task cards a single ticket; both delegate to the mounted skills.
    promptByLabel: { spec: promptPath("spec"), task: promptPath("task") },
    model,
    harness,
  };
  return [builder];
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const boardModule = BOARD_MODULES[parseChoice(boardSchema, env.BOARD ?? "linear")];
  const missing = [...boardModule.requiredEnv, "REPO_PATH"].filter((key) => !env[key]);
  if (missing.length > 0) throw new Error(`Missing required environment variables: ${missing.join(", ")}`);

  const board = boardModule.fromEnv(env);
  const harness = parseChoice(harnessSchema, env.AGENT_HARNESS ?? "claude");
  // Board and repository credentials never reach a harness: it only gets the parsed model access.
  const access = modelAccessFromEnv(env);
  const rules = defaultRules(board.defaults, env.AGENT_MODEL ?? "sonnet", harness);
  return {
    board,
    repoPath: env.REPO_PATH as string,
    baseBranch: env.BASE_BRANCH || "main",
    pollIntervalMs: parseChoice(pollIntervalSchema, env.POLL_INTERVAL_SECONDS ?? "30") * 1000,
    recordsDir: env.RECORDS_DIR || defaultRecordsDir(env),
    dashboardUrl: dashboardUrl(env.DASHBOARD_URL),
    githubToken: env.GITHUB_TOKEN || undefined,
    secrets: accessSecrets(access),
    harnesses: harnessesFor(env, rules, access),
    dispatcher: {
      rules,
      label: env.AGENT_LABEL ?? board.defaults.label,
      cloudLabel: env.CLOUD_LABEL ?? "agent:cloud",
      maxConcurrent: positiveInt(env, "MAX_CONCURRENT", 2),
    },
  };
}

/** Builds only the harnesses the rules run on: each parses its own settings, so an invalid one fails startup. */
function harnessesFor(env: NodeJS.ProcessEnv, rules: Rule[], access: ModelAccess): Partial<Record<HarnessName, Harness>> {
  const names = [...new Set(rules.map((rule) => rule.harness))];
  return Object.fromEntries(names.map((name) => [name, HARNESS_MODULES[name].fromEnv(env, access)]));
}

/** A link posted on a card must open in a browser, so a bare `host:port` is refused rather than posted. */
function dashboardUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const protocol = URL.parse(raw)?.protocol;
  if (protocol !== "http:" && protocol !== "https:") throw new Error(`DASHBOARD_URL must be an http(s) URL, got "${raw}"`);
  return raw;
}
