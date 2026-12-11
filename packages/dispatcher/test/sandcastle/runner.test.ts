import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentProvider, AgentStreamEvent, LoggingOption, run, SandboxProvider } from "@ai-hero/sandcastle";
import { RecordsReader, RecordsWriter, type BoardId, type CardKey, type Repository, type RunHandle } from "@baton/dispatcher-records";
import { afterEach, describe, expect, it } from "vitest";
import type { Card, CardId } from "../../src/board.ts";
import type { AgentJob } from "../../src/dispatcher.ts";
import type { Harness, HarnessJob, SandboxExtras, ToolCall } from "../../src/harnesses/harness.ts";
import { SandcastleRunner } from "../../src/sandcastle/runner.ts";
import type { SandboxFactories } from "../../src/sandcastle/sandboxes.ts";
import type { Rule } from "../../src/rules.ts";

const rule: Rule = {
  role: "builder",
  trigger: "Ready",
  claim: "In progress",
  success: "In review",
  failure: "Blocked",
  promptFile: "builder.md",
  model: "sonnet",
  harness: "claude",
};

const card: Card = { id: "1" as CardId, key: "MEN-7" as CardKey, repository: "acme/menu" as Repository, title: "Do it", description: "", state: "Ready", delegated: true, autopilot: false, target: "local", blockedBy: [], hasSubCards: false };
/** The branch and base the dispatcher hands a standalone card's builder. */
const job: AgentJob = { card, rule, target: "local", branch: "agent/men-7", base: "origin/main" };
const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A skills root whose builder manifest allowlists one skill. */
async function skillsRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "runner-skills-"));
  scratch.push(root);
  await mkdir(join(root, "pool"), { recursive: true });
  await writeFile(join(root, "builder.json"), JSON.stringify(["tdd"]));
  return root;
}

/** Wires a runner on fakes at every seam and records what crosses them, in order. */
async function harnessed(
  options: {
    failRun?: boolean;
    failSandbox?: boolean;
    /** What the agent streams while it runs, through the logging callback the runner hands Sandcastle. */
    stream?: AgentStreamEvent[];
    /** The credentials the harness hands the sandbox, and the env its agent always gets. */
    secrets?: string[];
    launchEnv?: Record<string, string>;
    /** Whether the harness only runs where the sandbox mounts what it stages; the fake cloud sandbox does not. */
    needsHostStaging?: boolean;
    /** The tool calls the harness finds in a raw line of its agent's output. */
    parseRawLine?: (line: string) => ToolCall[];
  } = {},
) {
  const events: string[] = [];
  const jobs: HarnessJob[] = [];
  const extras: SandboxExtras[] = [];
  let runOptions: Record<string, unknown> | undefined;
  const harness: Harness = {
    name: "claude",
    needsHostStaging: options.needsHostStaging ?? true,
    async prepare(job) {
      events.push("prepare");
      jobs.push(job);
      return {
        mounts: [{ hostPath: "/staged", sandboxPath: "/staged" }],
        env: { CONFIG_HOME: "/staged" },
        secrets: options.secrets ?? [],
        launch: { harness: "claude", model: "sonnet", env: { ANTHROPIC_API_KEY: "sk-ant", ...options.launchEnv }, sessions: {} },
        dispose: async () => {
          events.push("harness disposed");
        },
      };
    },
    parseRawLine: options.parseRawLine ?? (() => []),
  };
  const create: SandboxFactories["local"]["create"] = async (given) => {
    events.push("sandbox");
    extras.push(given);
    if (options.failSandbox) throw new Error("no sandbox");
    return {
      provider: {} as SandboxProvider,
      agentEnv: { ...given.env, SANDBOX_TMP: "/tmp/run", ANTHROPIC_API_KEY: "from-the-sandbox" },
      dispose: async () => {
        events.push("sandbox disposed");
      },
    };
  };
  const runAgent = (async (given: Record<string, unknown>) => {
    events.push("run");
    runOptions = given;
    const logging = given.logging as LoggingOption | undefined;
    for (const event of options.stream ?? []) if (logging?.type === "file") logging.onAgentStreamEvent?.(event);
    if (options.failRun) throw new Error("agent crashed");
    return { output: { status: "done", summary: "ok" }, commits: [{ sha: "abc" }] };
  }) as unknown as typeof run;
  const runner = new SandcastleRunner({
    repoPath: "/repo",
    harnesses: { claude: harness },
    sandboxes: {
      local: { harnesses: ["claude", "pi"], hostStaging: true, create },
      cloud: { harnesses: ["claude"], hostStaging: false, create },
    },
    skillsPath: await skillsRoot(),
    runAgent,
  });
  return { runner, events, jobs, extras, runOptions: () => runOptions, agent: () => runOptions?.agent as AgentProvider | undefined };
}

describe("SandcastleRunner", () => {
  it("prepares the harness, opens the sandbox with what it staged, and runs the agent it resolved in the sandbox env", async () => {
    const wired = await harnessed();

    const outcome = await wired.runner.run(job, new AbortController().signal);

    expect(outcome).toEqual({ status: "done", summary: "ok", branch: "agent/men-7", commits: ["abc"] });
    expect(wired.jobs[0]).toEqual({
      rule,
      skills: { pool: expect.stringMatching(/pool$/), names: ["tdd"] },
      checkout: { path: "/repo", baseRef: "origin/main" },
      hostStaging: true,
    });
    expect(wired.extras[0]).toEqual({ mounts: [{ hostPath: "/staged", sandboxPath: "/staged" }], env: { CONFIG_HOME: "/staged" } });
    // The launch's env wins over the sandbox's: the model access was chosen at startup.
    expect(wired.agent()).toMatchObject({ name: "claude-code", env: { CONFIG_HOME: "/staged", SANDBOX_TMP: "/tmp/run", ANTHROPIC_API_KEY: "sk-ant" } });
    expect(wired.runOptions()).toMatchObject({
      name: "MEN-7",
      cwd: "/repo",
      branchStrategy: { type: "branch", branch: "agent/men-7", baseBranch: "origin/main" },
    });
    // Without a recorded run, Sandcastle keeps its own default log.
    expect(wired.runOptions()).not.toHaveProperty("logging");
    expect(wired.events).toEqual(["prepare", "sandbox", "run", "sandbox disposed", "harness disposed"]);
  });

  it("works on the branch and the base the job names, and reports that branch", async () => {
    const wired = await harnessed();

    const outcome = await wired.runner.run(
      { ...job, branch: "agent/men-8", base: "origin/agent/men-2" },
      new AbortController().signal,
    );

    expect(outcome.branch).toBe("agent/men-8");
    expect(wired.jobs[0]?.checkout).toEqual({ path: "/repo", baseRef: "origin/agent/men-2" });
    expect(wired.runOptions()).toMatchObject({
      branchStrategy: { type: "branch", branch: "agent/men-8", baseBranch: "origin/agent/men-2" },
    });
  });

  it("hands the prompt the card's key, title and description, and the extra values the job's role gives", async () => {
    const wired = await harnessed();

    await wired.runner.run(
      { ...job, card: { ...card, title: "Refunds", description: "Refund an order." }, promptArgs: { BASE_BRANCH: "origin/main" } },
      new AbortController().signal,
    );

    expect(wired.runOptions()?.promptArgs).toEqual({
      CARD_KEY: "MEN-7",
      CARD_TITLE: "Refunds",
      CARD_DESCRIPTION: "Refund an order.",
      BASE_BRANCH: "origin/main",
    });
  });

  it("runs the rule's prompt whatever the card's needs", async () => {
    for (const needs of [{ autopilot: true }, { delegated: false }, {}]) {
      const wired = await harnessed();

      await wired.runner.run({ ...job, card: { ...card, ...needs } }, new AbortController().signal);

      expect(wired.runOptions()).toMatchObject({ promptFile: "builder.md" });
    }
  });

  it("disposes of the sandbox and the staging when the agent fails", async () => {
    const wired = await harnessed({ failRun: true });

    await expect(wired.runner.run(job, new AbortController().signal)).rejects.toThrow("agent crashed");
    expect(wired.events).toEqual(["prepare", "sandbox", "run", "sandbox disposed", "harness disposed"]);
  });

  it("disposes of the staging when the sandbox cannot be created", async () => {
    const wired = await harnessed({ failSandbox: true });

    await expect(wired.runner.run(job, new AbortController().signal)).rejects.toThrow("no sandbox");
    expect(wired.events).toEqual(["prepare", "sandbox", "harness disposed"]);
  });

  it("refuses a sandbox target the harness does not run on, before staging anything", async () => {
    const wired = await harnessed();

    await expect(wired.runner.run({ ...job, target: "cloud" }, new AbortController().signal)).rejects.toThrow(
      'harness "claude" is not supported in the cloud sandbox (it runs on: local)',
    );
    expect(wired.events).toEqual([]);
  });

  it("tells the harness whether the sandbox target mounts what it stages", async () => {
    const wired = await harnessed({ needsHostStaging: false });

    await wired.runner.run({ ...job, target: "cloud" }, new AbortController().signal);

    expect(wired.jobs[0]?.hostStaging).toBe(false);
  });

  it("tells the dispatcher which sandbox targets a rule's harness runs on, so it never claims an impossible run", async () => {
    const wired = await harnessed();

    expect(wired.runner.supports(rule, "local")).toBe(true);
    // The harness needs host staging, which the cloud sandbox does not mount.
    expect(wired.runner.supports(rule, "cloud")).toBe(false);
    expect((await harnessed({ needsHostStaging: false })).runner.supports(rule, "cloud")).toBe(true);
    // Not configured.
    expect(wired.runner.supports({ ...rule, harness: "pi" }, "local")).toBe(false);
  });

  it("never runs a harness in a sandbox whose image does not ship its agent", async () => {
    const piHarness = { name: "pi" as const, needsHostStaging: false, prepare: async () => { throw new Error("staged"); }, parseRawLine: () => [] };
    const runner = new SandcastleRunner({
      repoPath: "/repo",
      harnesses: { pi: piHarness },
      sandboxes: {
        local: { harnesses: ["claude", "pi"], hostStaging: true, create: async () => ({ provider: {} as SandboxProvider }) },
        cloud: { harnesses: ["claude"], hostStaging: false, create: async () => ({ provider: {} as SandboxProvider }) },
      },
    });
    const piRule = { ...rule, harness: "pi" as const };

    expect(runner.supports(piRule, "cloud")).toBe(false);
    await expect(runner.run({ ...job, rule: piRule, target: "cloud" }, new AbortController().signal)).rejects.toThrow(
      'harness "pi" is not supported in the cloud sandbox (it runs on: local)',
    );
  });

  it("refuses a rule whose harness is not configured", async () => {
    const wired = await harnessed();

    await expect(
      wired.runner.run({ ...job, rule: { ...rule, harness: "pi" } }, new AbortController().signal),
    ).rejects.toThrow('harness "pi" is not configured');
  });
});

describe("SandcastleRunner and the run's records", () => {
  const at = new Date("2026-12-09T10:00:00Z");

  /** An open run on a fresh records directory, read back through the reader. */
  async function openRun(): Promise<{ run: RunHandle; reader: RecordsReader }> {
    const dir = await mkdtemp(join(tmpdir(), "runner-records-"));
    scratch.push(dir);
    const run = await new RecordsWriter({ dir }).openRun({
      repository: "acme/menu" as Repository,
      cardKey: "MEN-7" as CardKey,
      cardTitle: "Do it",
      boardId: "linear:MEN" as BoardId,
      role: "builder",
      harness: "claude",
      model: "sonnet",
      target: "local",
      branch: "agent/men-7",
    });
    return { run, reader: new RecordsReader({ dir }) };
  }

  async function timelineOf(reader: RecordsReader, run: RunHandle): Promise<string[]> {
    const { events } = await reader.readTimeline(run.id);
    return events.map((event) => `${event.source} ${event.kind}: ${event.tool ? `${event.tool}(${event.text})` : event.text}`);
  }

  it("forwards the agent's text, tool calls and raw lines to the run's timeline, in order", async () => {
    const { run, reader } = await openRun();
    const wired = await harnessed({
      stream: [
        { type: "raw", line: '{"type":"system"}', iteration: 1, timestamp: at },
        { type: "text", message: "Reading the card.", iteration: 1, timestamp: at },
        { type: "toolCall", name: "Bash", formattedArgs: "npm test", iteration: 1, timestamp: at },
      ],
    });

    await wired.runner.run({ ...job, run }, new AbortController().signal);

    expect(await timelineOf(reader, run)).toEqual([
      'agent raw: {"type":"system"}',
      "agent text: Reading the card.",
      "agent tool: Bash(npm test)",
    ]);
  });

  it("records the tool calls the harness finds in a raw line right after it, keeping the raw line", async () => {
    const { run, reader } = await openRun();
    const wired = await harnessed({
      parseRawLine: (line) => (line === "READ_AND_EDIT" ? [{ tool: "Read", text: "src/a.ts" }, { tool: "Edit", text: "src/a.ts" }] : []),
      stream: [
        { type: "raw", line: "READ_AND_EDIT", iteration: 1, timestamp: at },
        { type: "raw", line: "NOTHING", iteration: 1, timestamp: at },
        { type: "toolCall", name: "Bash", formattedArgs: "npm test", iteration: 1, timestamp: at },
      ],
    });

    await wired.runner.run({ ...job, run }, new AbortController().signal);

    expect(await timelineOf(reader, run)).toEqual([
      "agent raw: READ_AND_EDIT",
      "agent tool: Read(src/a.ts)",
      "agent tool: Edit(src/a.ts)",
      "agent raw: NOTHING",
      "agent tool: Bash(npm test)",
    ]);
  });

  it("leaves out the harness's calls to the tools Sandcastle types itself, so they are not recorded twice", async () => {
    const { run, reader } = await openRun();
    const wired = await harnessed({
      parseRawLine: (line) => (line === "BASH_AND_READ" ? [{ tool: "Bash", text: "npm test" }, { tool: "Read", text: "src/a.ts" }] : []),
      stream: [
        { type: "raw", line: "BASH_AND_READ", iteration: 1, timestamp: at },
        { type: "toolCall", name: "Bash", formattedArgs: "npm test", iteration: 1, timestamp: at },
      ],
    });

    await wired.runner.run({ ...job, run }, new AbortController().signal);

    expect(await timelineOf(reader, run)).toEqual(["agent raw: BASH_AND_READ", "agent tool: Read(src/a.ts)", "agent tool: Bash(npm test)"]);
  });

  it("logs Sandcastle to a file inside the run's directory", async () => {
    const { run } = await openRun();
    const wired = await harnessed();

    await wired.runner.run({ ...job, run }, new AbortController().signal);

    const logging = wired.runOptions()?.logging as LoggingOption;
    expect(logging.type).toBe("file");
    expect(logging.type === "file" && dirname(logging.path)).toBe(run.dir);
  });

  it("has the harness capture the transcript into the run's directory", async () => {
    const { run } = await openRun();
    const wired = await harnessed();

    await wired.runner.run({ ...job, run }, new AbortController().signal);

    expect(wired.jobs[0]?.transcriptDir).toBe(run.transcriptDir);
    expect(dirname(run.transcriptDir)).toBe(run.dir);
  });

  it("leaves the harness's session store alone for a run that is not recorded", async () => {
    const wired = await harnessed();

    await wired.runner.run(job, new AbortController().signal);

    expect(wired.jobs[0]).not.toHaveProperty("transcriptDir");
  });

  it("keeps the agent's events of a crashed run", async () => {
    const { run, reader } = await openRun();
    const wired = await harnessed({ failRun: true, stream: [{ type: "text", message: "Giving up.", iteration: 1, timestamp: at }] });

    await expect(wired.runner.run({ ...job, run }, new AbortController().signal)).rejects.toThrow("agent crashed");

    expect(await timelineOf(reader, run)).toEqual(["agent text: Giving up."]);
  });

  it("redacts every credential the harness injects, even when the agent prints them, and nothing else of the sandbox env", async () => {
    const { run, reader } = await openRun();
    const wired = await harnessed({
      // The harness declares its credentials, wherever it puts them (env or staged config files).
      secrets: ["iap-bearer-0123456789", "sk-or-abcdefghijkl"],
      launchEnv: {
        ANTHROPIC_AUTH_TOKEN: "sk-or-abcdefghijkl",
        ANTHROPIC_BASE_URL: "https://gateway.example/v1",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-4-5",
      },
      stream: [
        { type: "text", message: "My token is sk-or-abcdefghijkl, for claude-sonnet-4-5 at https://gateway.example/v1.", iteration: 1, timestamp: at },
        { type: "toolCall", name: "Bash", formattedArgs: "echo iap-bearer-0123456789", iteration: 1, timestamp: at },
        { type: "raw", line: '{"env":"/tmp/run sk-or-abcdefghijkl","home":"/staged"}', iteration: 1, timestamp: at },
      ],
    });

    await wired.runner.run({ ...job, run }, new AbortController().signal);

    expect(await timelineOf(reader, run)).toEqual([
      "agent text: My token is [redacted], for claude-sonnet-4-5 at https://gateway.example/v1.",
      "agent tool: Bash(echo [redacted])",
      'agent raw: {"env":"/tmp/run [redacted]","home":"/staged"}',
    ]);
  });
});
