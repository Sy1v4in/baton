import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProvider, run, SandboxProvider } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it } from "vitest";
import type { Card } from "../src/board.ts";
import type { Harness, HarnessJob, SandboxExtras } from "../src/harnesses/harness.ts";
import { promptFor, SandcastleRunner, type SandboxFactories } from "../src/runner.ts";
import type { Rule } from "../src/rules.ts";

const rule: Rule = {
  role: "builder",
  trigger: "Ready",
  claim: "In progress",
  success: "In review",
  failure: "Blocked",
  promptFile: "builder.md",
  model: "sonnet",
  harness: "claude",
  promptByLabel: { spec: "spec.md", task: "task.md" },
};

describe("promptFor", () => {
  it("picks the prompt mapped to a card label", () => {
    expect(promptFor(rule, ["ready-for-agent", "task"])).toBe("task.md");
    expect(promptFor(rule, ["spec"])).toBe("spec.md");
  });

  it("falls back to the rule prompt when no label matches or nothing is mapped", () => {
    expect(promptFor(rule, ["ready-for-agent"])).toBe("builder.md");
    expect(promptFor({ ...rule, promptByLabel: undefined }, ["task"])).toBe("builder.md");
  });
});

const card: Card = { id: "1", key: "MEN-7", repository: "acme/menu", title: "Do it", description: "", state: "Ready", labels: [] };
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
async function harnessed(options: { failRun?: boolean; failSandbox?: boolean } = {}) {
  const events: string[] = [];
  const jobs: HarnessJob[] = [];
  const agentEnvs: Record<string, string>[] = [];
  const extras: SandboxExtras[] = [];
  let runOptions: Record<string, unknown> | undefined;
  const harness: Harness = {
    name: "claude",
    sandboxes: ["local"],
    async prepare(job) {
      events.push("prepare");
      jobs.push(job);
      return {
        mounts: [{ hostPath: "/staged", sandboxPath: "/staged" }],
        env: { CONFIG_HOME: "/staged" },
        agent(env) {
          agentEnvs.push(env);
          return { name: "fake" } as unknown as AgentProvider;
        },
        dispose: async () => {
          events.push("harness disposed");
        },
      };
    },
  };
  const local: SandboxFactories["local"] = async (given) => {
    events.push("sandbox");
    extras.push(given);
    if (options.failSandbox) throw new Error("no sandbox");
    return {
      provider: {} as SandboxProvider,
      agentEnv: { ...given.env, SANDBOX_TMP: "/tmp/run" },
      dispose: async () => {
        events.push("sandbox disposed");
      },
    };
  };
  const runAgent = (async (given: Record<string, unknown>) => {
    events.push("run");
    runOptions = given;
    if (options.failRun) throw new Error("agent crashed");
    return { output: { status: "done", summary: "ok" }, commits: [{ sha: "abc" }] };
  }) as unknown as typeof run;
  const runner = new SandcastleRunner({
    repoPath: "/repo",
    base: {
      ref: "origin/main",
      refresh: async () => {
        events.push("base refreshed");
      },
    },
    harnesses: { claude: harness },
    sandboxes: { local, cloud: local },
    skillsPath: await skillsRoot(),
    runAgent,
  });
  return { runner, events, jobs, agentEnvs, extras, runOptions: () => runOptions };
}

describe("SandcastleRunner", () => {
  it("prepares the harness, opens the sandbox with what it staged, and runs the agent it builds from the sandbox env", async () => {
    const wired = await harnessed();

    const outcome = await wired.runner.run({ card, rule, target: "local" }, new AbortController().signal);

    expect(outcome).toEqual({ status: "done", summary: "ok", branch: "agent/men-7", commits: ["abc"] });
    expect(wired.jobs[0]).toEqual({ rule, skills: { pool: expect.stringMatching(/pool$/), names: ["tdd"] } });
    expect(wired.extras[0]).toEqual({ mounts: [{ hostPath: "/staged", sandboxPath: "/staged" }], env: { CONFIG_HOME: "/staged" } });
    expect(wired.agentEnvs[0]).toEqual({ CONFIG_HOME: "/staged", SANDBOX_TMP: "/tmp/run" });
    expect(wired.runOptions()).toMatchObject({
      name: "MEN-7",
      cwd: "/repo",
      agent: { name: "fake" },
      branchStrategy: { type: "branch", branch: "agent/men-7", baseBranch: "origin/main" },
    });
    expect(wired.events).toEqual(["prepare", "sandbox", "run", "sandbox disposed", "harness disposed"]);
  });

  it("refreshes the base it forks card branches from", async () => {
    const wired = await harnessed();

    await wired.runner.refreshBase();

    expect(wired.events).toEqual(["base refreshed"]);
  });

  it("disposes of the sandbox and the staging when the agent fails", async () => {
    const wired = await harnessed({ failRun: true });

    await expect(wired.runner.run({ card, rule, target: "local" }, new AbortController().signal)).rejects.toThrow("agent crashed");
    expect(wired.events).toEqual(["prepare", "sandbox", "run", "sandbox disposed", "harness disposed"]);
  });

  it("disposes of the staging when the sandbox cannot be created", async () => {
    const wired = await harnessed({ failSandbox: true });

    await expect(wired.runner.run({ card, rule, target: "local" }, new AbortController().signal)).rejects.toThrow("no sandbox");
    expect(wired.events).toEqual(["prepare", "sandbox", "harness disposed"]);
  });

  it("refuses a sandbox target the harness does not run on, before staging anything", async () => {
    const wired = await harnessed();

    await expect(wired.runner.run({ card, rule, target: "cloud" }, new AbortController().signal)).rejects.toThrow(
      'harness "claude" is not supported in the cloud sandbox (it runs on: local)',
    );
    expect(wired.events).toEqual([]);
  });

  it("refuses a rule whose harness is not configured", async () => {
    const wired = await harnessed();

    await expect(
      wired.runner.run({ card, rule: { ...rule, harness: "pi" }, target: "local" }, new AbortController().signal),
    ).rejects.toThrow('harness "pi" is not configured');
  });
});
