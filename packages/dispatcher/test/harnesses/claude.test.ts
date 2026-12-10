import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeCodeOptions } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it } from "vitest";
import { claudeAccessEnv } from "../../src/harnesses/claude/access.ts";
import { claudeSettingsFromEnv, createClaudeHarness } from "../../src/harnesses/claude/index.ts";
import type { ModelAccess } from "../../src/model-access.ts";
import { cleanScratch, fixturePool, recordingProvider, rule, unusedCheckout } from "./fixtures.ts";

afterEach(cleanScratch);

const access: ModelAccess = { gateway: "anthropic", credential: { apiKey: "sk-ant" } };

describe("claude harness", () => {
  it("stages the role's skills in a redirected config home the sandbox mounts", async () => {
    const pool = await fixturePool(["a", "b"]);

    const run = await createClaudeHarness({ access }).prepare({ rule, skills: { pool, names: ["a"] }, checkout: unusedCheckout });

    const configDir = run.env.CLAUDE_CONFIG_DIR!;
    expect(existsSync(join(configDir, "skills", "a", "nested", "file.txt"))).toBe(true);
    expect(existsSync(join(configDir, "skills", "b"))).toBe(false);
    expect(run.mounts).toHaveLength(1);
    expect(configDir.startsWith(run.mounts[0]!.hostPath)).toBe(true);
    await run.dispose();
    expect(existsSync(run.mounts[0]!.hostPath)).toBe(false);
  });

  it("stages nothing and keeps the default session store without skills", async () => {
    const recorder = recordingProvider<ClaudeCodeOptions>();

    const run = await createClaudeHarness({ access, provider: recorder.factory }).prepare({ rule, skills: { pool: "/nowhere", names: [] }, checkout: unusedCheckout });
    run.agent({});

    expect(run.mounts).toEqual([]);
    expect(run.env).toEqual({});
    expect(recorder.calls[0]?.options).toEqual({ env: { ANTHROPIC_API_KEY: "sk-ant" }, captureSessions: true });
    await run.dispose();
  });

  it("reaches the model through the gateway, fetching the IAP bearer per run, over the sandbox env", async () => {
    const pool = await fixturePool(["a"]);
    const recorder = recordingProvider<ClaudeCodeOptions>();
    const litellm: ModelAccess = { gateway: "litellm", baseUrl: "https://litellm.example", virtualKey: "vk", bearerHelper: "printf fresh" };

    const run = await createClaudeHarness({ access: litellm, provider: recorder.factory }).prepare({ rule, skills: { pool, names: ["a"] }, checkout: unusedCheckout });
    run.agent({ ...run.env, ANTHROPIC_AUTH_TOKEN: "stale", CLAUDE_CODE_TMPDIR: "/tmp/run" });

    const configDir = run.env.CLAUDE_CONFIG_DIR!;
    expect(recorder.calls[0]).toEqual({
      model: "sonnet",
      options: {
        env: {
          CLAUDE_CONFIG_DIR: configDir,
          CLAUDE_CODE_TMPDIR: "/tmp/run",
          ANTHROPIC_BASE_URL: "https://litellm.example",
          ANTHROPIC_AUTH_TOKEN: "fresh",
          ANTHROPIC_CUSTOM_HEADERS: "x-litellm-api-key: Bearer vk",
        },
        captureSessions: true,
        sessionStorage: { sandboxProjectsDir: join(configDir, "projects") },
      },
    });
    // The records redact them, the per-run bearer included.
    expect(run.secrets).toEqual(["vk", "fresh"]);
    await run.dispose();
  });

  it("forwards the model aliases it was configured with", async () => {
    const recorder = recordingProvider<ClaudeCodeOptions>();
    const settings = claudeSettingsFromEnv({ ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-x", ANTHROPIC_BASE_URL: "ignored" });

    const run = await createClaudeHarness({ access, settings, provider: recorder.factory }).prepare({ rule, skills: { pool: "/nowhere", names: [] }, checkout: unusedCheckout });
    run.agent({});

    expect(settings).toEqual({ modelAliases: { ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-x" } });
    expect(recorder.calls[0]?.options?.env).toEqual({ ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-x", ANTHROPIC_API_KEY: "sk-ant" });
    await run.dispose();
  });

  it("leaves the session store alone when the sandbox did not export the config home (cloud)", async () => {
    const pool = await fixturePool(["a"]);
    const recorder = recordingProvider<ClaudeCodeOptions>();

    const run = await createClaudeHarness({ access, provider: recorder.factory }).prepare({ rule, skills: { pool, names: ["a"] }, checkout: unusedCheckout });
    run.agent({});

    expect(recorder.calls[0]?.options?.sessionStorage).toBeUndefined();
    await run.dispose();
  });

  it("captures the session into the run's transcript directory rather than the operator's Claude Code home", async () => {
    const pool = await fixturePool(["a"]);
    const transcriptDir = "/records/runs/acme/menu/MEN-1/1/transcript";

    const run = await createClaudeHarness({ access }).prepare({ rule, skills: { pool, names: ["a"] }, checkout: unusedCheckout, transcriptDir });
    const agent = run.agent({ ...run.env });

    expect(agent.sessionStorage?.hostSessionFilePath("/repo", "0b1c")).toBe(join(transcriptDir, "-repo", "0b1c.jsonl"));
    await run.dispose();
  });

  it("fails on a skill the pool does not have", async () => {
    const pool = await fixturePool(["a"]);

    await expect(createClaudeHarness({ access }).prepare({ rule, skills: { pool, names: ["nope"] }, checkout: unusedCheckout })).rejects.toThrow(
      'skills/pool has no skill "nope"',
    );
  });

  it("runs on both sandbox targets", () => {
    expect(createClaudeHarness({ access }).sandboxes).toEqual(["local", "cloud"]);
  });
});

describe("claudeAccessEnv", () => {
  it("uses an Anthropic key or a Claude subscription token as is", () => {
    expect(claudeAccessEnv({ gateway: "anthropic", credential: { apiKey: "sk-ant" } })).toEqual({ ANTHROPIC_API_KEY: "sk-ant" });
    expect(claudeAccessEnv({ gateway: "anthropic", credential: { oauthToken: "oat" } })).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "oat" });
  });

  it("reaches OpenRouter the way OpenRouter documents for Claude Code", () => {
    expect(claudeAccessEnv({ gateway: "openrouter", apiKey: "sk-or" })).toEqual({
      ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
      ANTHROPIC_AUTH_TOKEN: "sk-or",
      ANTHROPIC_API_KEY: "",
    });
  });

  it("sends the IAP bearer as the token and the virtual key as a custom header behind an IAP", () => {
    expect(
      claudeAccessEnv({ gateway: "litellm", baseUrl: "https://litellm.example", virtualKey: "sk-litellm", bearer: "iap" }),
    ).toEqual({
      ANTHROPIC_BASE_URL: "https://litellm.example",
      ANTHROPIC_AUTH_TOKEN: "iap",
      ANTHROPIC_CUSTOM_HEADERS: "x-litellm-api-key: Bearer sk-litellm",
    });
  });

  it("sends the virtual key as the token without an IAP", () => {
    expect(claudeAccessEnv({ gateway: "litellm", baseUrl: "https://litellm.example", virtualKey: "sk-litellm" })).toEqual({
      ANTHROPIC_BASE_URL: "https://litellm.example",
      ANTHROPIC_AUTH_TOKEN: "sk-litellm",
    });
  });
});

/**
 * Lines as Claude Code prints them with `--output-format stream-json --verbose`: the envelope Sandcastle's own
 * parser reads (`parseStreamJsonLine`: an `assistant` message whose content holds `tool_use` blocks), with the
 * input fields of Claude Code's built-in tools.
 */
function assistantLine(...content: object[]): string {
  return JSON.stringify({
    type: "assistant",
    message: {
      id: "msg_01XcV9",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-5-20250929",
      content,
      stop_reason: null,
      usage: { input_tokens: 4, cache_creation_input_tokens: 1520, cache_read_input_tokens: 13880, output_tokens: 88 },
    },
    parent_tool_use_id: null,
    session_id: "5f0c2c8e-3a51-4c1e-9d7e-2b6f3f2d9a10",
  });
}
const toolUse = (name: string, input: object) => ({ type: "tool_use", id: `toolu_${name}`, name, input });

describe("claude harness raw lines", () => {
  const parse = (line: string) => createClaudeHarness({ access }).parseRawLine(line);

  it("turns a file read into a tool event naming the file", () => {
    expect(parse(assistantLine(toolUse("Read", { file_path: "/repo/src/runner.ts", offset: 40, limit: 80 })))).toEqual([
      { tool: "Read", text: "/repo/src/runner.ts" },
    ]);
  });

  it.each([
    ["Edit", { file_path: "/repo/src/board.ts", old_string: "a", new_string: "b", replace_all: false }, "/repo/src/board.ts"],
    ["Write", { file_path: "/repo/test/board.test.ts", content: "import { it } from 'vitest';\n" }, "/repo/test/board.test.ts"],
    ["Grep", { pattern: "parseRawLine", path: "/repo/src", glob: "*.ts", output_mode: "files_with_matches" }, "parseRawLine"],
    ["Glob", { pattern: "src/**/*.test.ts", path: "/repo" }, "src/**/*.test.ts"],
  ])("turns a %s call into a tool event naming its file or pattern", (name, input, text) => {
    expect(parse(assistantLine(toolUse(name, input)))).toEqual([{ tool: name, text }]);
  });

  it("leaves out the tools Sandcastle already types, so they are not recorded twice", () => {
    const line = assistantLine(
      { type: "text", text: "Let me look at the runner." },
      toolUse("Bash", { command: "npm test", description: "Run the tests" }),
      toolUse("Read", { file_path: "/repo/src/runner.ts" }),
      toolUse("WebSearch", { query: "sandcastle stream-json" }),
      toolUse("WebFetch", { url: "https://example.com", prompt: "summarise" }),
      toolUse("Agent", { description: "Explore the repo", prompt: "...", subagent_type: "Explore" }),
    );

    expect(parse(line)).toEqual([{ tool: "Read", text: "/repo/src/runner.ts" }]);
  });

  it.each([
    ["a line that is not JSON", "Error: connect ECONNREFUSED 127.0.0.1:4000"],
    ["a truncated line", assistantLine(toolUse("Read", { file_path: "/repo/a.ts" })).slice(0, 60)],
    ["JSON that is not an object", "[1,2]"],
    ["the init line", JSON.stringify({ type: "system", subtype: "init", session_id: "5f0c", tools: ["Read", "Edit"], model: "sonnet" })],
    [
      "a tool result",
      JSON.stringify({
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_Read", content: "1\timport ..." }] },
        parent_tool_use_id: null,
      }),
    ],
    ["the result line", JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "<result>...</result>" })],
    ["an assistant message without content", JSON.stringify({ type: "assistant", message: { role: "assistant" } })],
    ["a tool Claude Code does not ship", assistantLine(toolUse("mcp__linear__get_issue", { id: "MEN-1" }))],
    ["a file tool without its field", assistantLine(toolUse("Read", { path: "/repo/a.ts" }))],
    ["a file tool whose input is not an object", assistantLine({ type: "tool_use", id: "toolu_1", name: "Read", input: "a.ts" })],
    ["a content block that is not an object", assistantLine("Read" as unknown as object)],
  ])("finds no tool call in %s", (_, line) => {
    expect(parse(line)).toEqual([]);
  });
});
