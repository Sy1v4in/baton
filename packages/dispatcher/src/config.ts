import { fileURLToPath } from "node:url";
import { defaultRecordsDir } from "@kanban-agents/dispatcher-records";
import { z } from "zod";
import type { DispatcherConfig, Rule } from "./rules.ts";
import { HARNESS_MODULES } from "./harnesses/index.ts";
import type { Harness, HarnessName } from "./harnesses/harness.ts";
import { accessSecrets, type ModelAccess, modelAccessFromEnv } from "./model-access.ts";
import type { GitRunner } from "./git.ts";

const promptPath = (name: string) => fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));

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
  /** Branch of `origin` that new agent branches fork from, fetched before agents start. */
  baseBranch: string;
  pollIntervalMs: number;
  /** Where the dispatcher records its runs (`RECORDS_DIR`), outside any repository by default. */
  recordsDir: string;
  /** The dashboard's base URL (`DASHBOARD_URL`); comments link to runs only when it is set. */
  dashboardUrl?: string;
  /**
   * The gateway credential, which the records redact from every run. A run adds what only it knows (the
   * per-run bearer, its sandbox env).
   */
  secrets: string[];
  /** The configured harness of every harness a rule runs on, each holding the model access it translates. */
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
  // Board and repository credentials never reach a harness: it only gets the parsed model access.
  const access = modelAccessFromEnv(env);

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
      ...common(env, "github", harness, access),
    };
  }
  return { board: linearBoard(env), ...common(env, "linear", harness, access) };
}

function linearBoard(env: NodeJS.ProcessEnv): BoardConfig {
  return { kind: "linear", linear: { apiKey: env.LINEAR_API_KEY as string, teamKey: env.LINEAR_TEAM_KEY ?? "MEN" } };
}

function common(env: NodeJS.ProcessEnv, kind: "linear" | "github", harness: HarnessName, access: ModelAccess): Omit<AppConfig, "board"> {
  const rules = defaultRules(kind, env.AGENT_MODEL ?? "sonnet", harness);
  return {
    repoPath: env.REPO_PATH as string,
    baseBranch: env.BASE_BRANCH || "main",
    pollIntervalMs: parseChoice(pollIntervalSchema, env.POLL_INTERVAL_SECONDS ?? "30") * 1000,
    recordsDir: env.RECORDS_DIR || defaultRecordsDir(env),
    dashboardUrl: dashboardUrl(env.DASHBOARD_URL),
    secrets: accessSecrets(access),
    harnesses: harnessesFor(env, rules, access),
    dispatcher: {
      rules,
      label: env.AGENT_LABEL ?? (kind === "github" ? "ready-for-agent" : "agent"),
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

/** The board's id in the dispatcher records: one dispatcher status per board, and every run names its board. */
export function boardId(board: BoardConfig): string {
  if (board.kind === "github") return `github:${board.github.owner}/projects/${board.github.projectNumber}`;
  return `linear:${board.linear.teamKey}`;
}

function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback?: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback ?? Number.NaN;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer, got "${raw}"`);
  return value;
}

/** `git@host:owner/repo.git`, the scp-like SSH form git accepts without a scheme. */
const SCP_LIKE_REMOTE = /^[^@/\s]+@[^:/\s]+:(?<path>[^\s]+)$/;
/** `https://host/owner/repo.git`, `ssh://git@host/owner/repo.git` and other scheme URLs. */
const URL_REMOTE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s]+\/(?<path>[^\s]+)$/i;
const OWNER_REPO_PATH = /^\/?(?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?\/?$/;
/** The `user:token@` of a scheme URL: a remote may embed a credential, which an error message must never print. */
const URL_USERINFO = /^(?<scheme>[a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i;

/**
 * The `owner/repo` of the checkout's origin remote. A Linear card carries no repository of its own,
 * so its work lands in the repository REPO_PATH was cloned from.
 */
export async function originRepository(runGit: GitRunner): Promise<string> {
  let url: string;
  try {
    url = (await runGit(["remote", "get-url", "origin"])).trim();
  } catch (error) {
    throw new Error(`could not read the origin remote of REPO_PATH: ${error instanceof Error ? error.message : String(error)}`);
  }
  const path = (SCP_LIKE_REMOTE.exec(url) ?? URL_REMOTE.exec(url))?.groups?.path ?? "";
  const match = OWNER_REPO_PATH.exec(path);
  if (!match?.groups) throw new Error(`the origin remote of REPO_PATH does not name an owner/repo repository: ${url.replace(URL_USERINFO, "$<scheme>")}`);
  return `${match.groups.owner}/${match.groups.repo}`;
}
