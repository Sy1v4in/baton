import { join } from "node:path";
import type { ClaudeCodeOptions, PiOptions } from "@ai-hero/sandcastle";
import { describe, expect, it } from "vitest";
import type { AgentLaunch } from "../../src/harnesses/harness.ts";
import { agentFor, type AgentProviders } from "../../src/sandcastle/agents.ts";

/** Records every (model, options) a launch hands Sandcastle's provider factories. */
function recordingProviders() {
  const calls: Array<{ factory: keyof AgentProviders; model: string; options: ClaudeCodeOptions | PiOptions | undefined }> = [];
  const record = (factory: keyof AgentProviders) => (model: string, options?: ClaudeCodeOptions | PiOptions) => {
    calls.push({ factory, model, options });
    return { name: "recorded" };
  };
  return { calls, providers: { claudeCode: record("claudeCode"), pi: record("pi") } as never as AgentProviders };
}

const transcriptDir = "/records/runs/acme/menu/MEN-1/1/transcript";
const claude: AgentLaunch = { harness: "claude", model: "sonnet", env: { ANTHROPIC_API_KEY: "sk-ant" }, sessions: {} };
const pi: AgentLaunch = { harness: "pi", model: "openrouter/deepseek", env: { OPENROUTER_API_KEY: "sk-or" }, sessions: {}, thinking: "low" };

describe("a harness's launch on Sandcastle", () => {
  it("starts Claude Code with the launch's model, its env over the sandbox's, and captured sessions in the store it names", () => {
    const { calls, providers } = recordingProviders();

    agentFor(
      { ...claude, sessions: { sandboxDir: "/home/.claude/projects", hostDir: transcriptDir } },
      { CLAUDE_CODE_TMPDIR: "/tmp/run", ANTHROPIC_API_KEY: "stale" },
      providers,
    );

    expect(calls).toEqual([
      {
        factory: "claudeCode",
        model: "sonnet",
        options: {
          env: { CLAUDE_CODE_TMPDIR: "/tmp/run", ANTHROPIC_API_KEY: "sk-ant" },
          captureSessions: true,
          sessionStorage: { sandboxProjectsDir: "/home/.claude/projects", hostProjectsDir: transcriptDir },
        },
      },
    ]);
  });

  it("starts pi with its thinking level and its own names for the session store", () => {
    const { calls, providers } = recordingProviders();

    agentFor({ ...pi, sessions: { sandboxDir: "/home/pi/sessions" } }, { PI_CODING_AGENT_DIR: "/home/pi" }, providers);

    expect(calls).toEqual([
      {
        factory: "pi",
        model: "openrouter/deepseek",
        options: {
          env: { PI_CODING_AGENT_DIR: "/home/pi", OPENROUTER_API_KEY: "sk-or" },
          captureSessions: true,
          thinking: "low",
          sessionStorage: { sandboxSessionsDir: "/home/pi/sessions" },
        },
      },
    ]);
  });

  it("leaves Sandcastle's session store alone when the launch names none", () => {
    const { calls, providers } = recordingProviders();

    agentFor(claude, {}, providers);
    agentFor(pi, {}, providers);

    expect(calls.map((call) => call.options)).not.toContainEqual(expect.objectContaining({ sessionStorage: expect.anything() }));
  });

  it("captures a Claude Code session into the launch's host directory rather than the operator's Claude Code home", () => {
    const agent = agentFor({ ...claude, sessions: { hostDir: transcriptDir } }, {});

    expect(agent.sessionStorage?.hostSessionFilePath("/repo", "0b1c")).toBe(join(transcriptDir, "-repo", "0b1c.jsonl"));
  });

  it("captures a pi session into the launch's host directory rather than the operator's pi home", () => {
    const agent = agentFor({ ...pi, sessions: { hostDir: transcriptDir } }, {});

    // Before capture, pi's store names the directory the run's session will be written to.
    expect(agent.sessionStorage?.hostSessionFilePath("/repo", "0b1c")).toBe(join(transcriptDir, "--repo--"));
  });
});
