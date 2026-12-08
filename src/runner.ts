import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Output, run, type SandboxProvider } from "@ai-hero/sandcastle";
import { z } from "zod";
import { thinkingSchema } from "./harnesses/pi/index.ts";
import { type LiteLLMConfig, litellmSeedFiles } from "./harnesses/pi/litellm.ts";
import { writeFiles } from "./harnesses/staging.ts";
import { defaultExtensionsPath, stageExtensions } from "./extensions.ts";
import { HARNESSES, type HarnessDescriptor } from "./harnesses.ts";
import type { AgentJob, AgentOutcome, AgentRunner } from "./dispatcher.ts";
import type { Rule, SandboxTarget } from "./rules.ts";
import type { SandboxExtras } from "./harnesses/harness.ts";
import { defaultSkillsPath, loadManifest, stageSkills } from "./skills.ts";

const agentResultSchema = z.object({
  status: z.enum(["done", "blocked"]),
  summary: z.string().min(1),
  /** The branch holding the work when it is not the default agent/<card-key> (a spec's integration branch). */
  branch: z.string().min(1).optional(),
});

/** What one run needs from a sandbox target: the provider, extra agent env, and cleanup once the run is over. */
export type PreparedSandbox = {
  provider: SandboxProvider;
  agentEnv?: Record<string, string>;
  dispose?: () => Promise<void>;
};

/** The prompt for a card: the one mapped to one of its labels, else the rule's default. */
export function promptFor(rule: Rule, labels: string[]): string {
  for (const label of labels) {
    const file = rule.promptByLabel?.[label];
    if (file) return file;
  }
  return rule.promptFile;
}

export type SandboxFactories = Record<SandboxTarget, (extras: SandboxExtras) => Promise<PreparedSandbox>>;

/**
 * The host runs the mode's credential helper (it needs the host's toolchain and tokens, which the
 * sandbox cannot see) and hands the sandbox the static result, so Claude Code never has to resolve
 * a helper of its own.
 */
const execFileAsync = promisify(execFile);

export async function bearerToken(command: string): Promise<string | undefined> {
  const { stdout } = await execFileAsync("/bin/sh", ["-c", command]);
  const token = stdout.trim();
  return token || undefined;
}

export type SandcastleRunnerOptions = {
  /** Host checkout the agents work on. Each card gets its own branch and worktree under `.sandcastle/`. */
  repoPath: string;
  /** Model credentials and gateway settings. Sandboxes hide `~/.claude`, so they must be passed explicitly. */
  agentEnv: Record<string, string>;
  /** Optional host command whose stdout becomes the agent's `ANTHROPIC_AUTH_TOKEN`, refreshed per run. */
  authTokenHelper?: string;
  /** Reasoning level for harnesses that accept one (pi); ignored by claude. */
  thinking?: z.infer<typeof thinkingSchema>;
  /** litellm provider wiring, materialised into the sandbox's config seeds for pi runs. */
  litellm?: LiteLLMConfig;
  sandboxes: SandboxFactories;
  /** Root of the vendored skills pool and role manifests. Resolved relative to the package by default. */
  skillsPath?: string;
  /** Root of the vendored extension packages. Resolved relative to the package by default. */
  extensionsPath?: string;
};

/** Runs one card in a Sandcastle sandbox. The agent never sees board credentials: it only reports back. */
export class SandcastleRunner implements AgentRunner {
  private readonly options: SandcastleRunnerOptions;

  constructor(options: SandcastleRunnerOptions) {
    this.options = options;
  }

  async run({ card, rule, target }: AgentJob, signal: AbortSignal): Promise<AgentOutcome> {
    if (target === "cloud" && rule.harness !== "claude") {
      throw new Error(`harness "${rule.harness}" is not supported in the cloud sandbox (only claude is)`);
    }
    const branch = branchFor(card.key);
    const harness = HARNESSES[rule.harness];
    // Fetched first: the seed for pi's litellm provider needs the same fresh bearer the agent uses.
    const token = this.options.authTokenHelper ? await bearerToken(this.options.authTokenHelper) : undefined;
    const { extras, stagingDir } = await this.prepareSkills(rule, harness, token);
    const sandbox = await this.options.sandboxes[target](extras);
    const agentEnv = { ...this.options.agentEnv, ...sandbox.agentEnv };
    if (token) agentEnv.ANTHROPIC_AUTH_TOKEN = token;
    const options: Record<string, unknown> = { env: agentEnv, captureSessions: harness.captureSessions };
    const configDir = agentEnv[harness.skills.configEnv];
    if (configDir) {
      // Staged skills redirect the harness's config home to a private staging dir, so its session
      // transcripts land there too, not in the sandbox's default home. Point the capture at the
      // redirected transcripts dir, or Sandcastle fails to find the session file (ENOENT).
      options.sessionStorage = { [harness.sessionStorage.field]: harness.sessionStorage.dir(configDir) };
    }
    if (harness.thinking && this.options.thinking) options.thinking = this.options.thinking;
    try {
      const result = await run({
        name: card.key,
        agent: harness.provider(rule.model, options),
        sandbox: sandbox.provider,
        cwd: this.options.repoPath,
        branchStrategy: { type: "branch", branch },
        promptFile: promptFor(rule, card.labels),
        // Prompt arguments are inert text in Sandcastle, so card content cannot inject shell commands.
        promptArgs: {
          CARD_KEY: card.key,
          CARD_TITLE: card.title,
          CARD_DESCRIPTION: card.description || "(no description)",
        },
        output: Output.object({ tag: "result", schema: agentResultSchema, maxRetries: 1 }),
        signal,
      });
      // The agent may report the branch its work lives on (a spec's integration branch);
      // otherwise the default agent/<card-key> is where the host publishes from.
      const publishBranch = result.output.branch ?? branch;
      return { ...result.output, branch: publishBranch, commits: result.commits.map((commit) => commit.sha) };
    } finally {
      await sandbox.dispose?.();
      if (stagingDir) await rm(stagingDir, { recursive: true, force: true });
    }
  }

  /** Stages the rule's role skills, the harness's extensions and its config seeds into a disposable
   *  config home the sandbox mounts read-write. */
  private async prepareSkills(
    rule: Rule,
    harness: HarnessDescriptor,
    token: string | undefined,
  ): Promise<{ extras: SandboxExtras; stagingDir: string | null }> {
    const skillsPath = this.options.skillsPath ?? defaultSkillsPath();
    const names = await loadManifest(skillsPath, rule.role);
    if (names.length === 0 && !harness.extensions && harness.seeds !== "litellm") {
      return { extras: { mounts: [], env: {} }, stagingDir: null };
    }
    const root = await realpath(await mkdtemp(join(tmpdir(), "kanban-skills-")));
    const configDir = harness.skills.configDir(root);
    await stageSkills(join(skillsPath, "pool"), names, harness.skills.skillsDir(configDir));
    if (harness.extensions) {
      const extensionsPath = this.options.extensionsPath ?? defaultExtensionsPath();
      await stageExtensions(join(extensionsPath, "pool"), [...harness.extensions.entries], harness.extensions.dir(configDir));
    }
    if (harness.seeds === "litellm" && this.options.litellm) {
      const litellm = this.options.litellm;
      await writeFiles(configDir, litellmSeedFiles(litellm, rule.model, token));
    }
    return {
      extras: {
        mounts: [{ hostPath: root, sandboxPath: root }],
        env: { [harness.skills.configEnv]: configDir },
      },
      stagingDir: root,
    };
  }
}

export function branchFor(cardKey: string): string {
  return `agent/${cardKey.toLowerCase()}`;
}

export const defaultSandboxes: SandboxFactories = {
  local: async (extras: SandboxExtras) => {
    // Claude Code writes to /tmp/claude-<uid> unless told otherwise, and native sandboxes keep /tmp
    // read-only, so each run gets its own writable temp dir. Mounts must use the resolved host path.
    const tmp = await realpath(await mkdtemp(join(tmpdir(), "kanban-agent-")));
    const mounts = [{ hostPath: tmp, sandboxPath: tmp }, ...extras.mounts];
    const provider =
      process.platform === "darwin"
        ? (await import("@ai-hero/sandcastle/sandboxes/seatbelt")).seatbelt({ mounts })
        : (await import("@ai-hero/sandcastle/sandboxes/bwrap")).bwrap({ mounts });
    return {
      provider,
      agentEnv: { CLAUDE_CODE_TMPDIR: tmp, ...extras.env },
      dispose: () => rm(tmp, { recursive: true, force: true }),
    };
  },
  cloud: async () => {
    // The cloud sandbox cannot mount host paths, so staged skills (extras) are ignored.
    const { e2b } = await import("@ai-hero/sandcastle/sandboxes/e2b");
    return { provider: e2b({ template: "claude" }) };
  },
};
