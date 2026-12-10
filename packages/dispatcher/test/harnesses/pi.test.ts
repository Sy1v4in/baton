import { existsSync, realpathSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PiOptions } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it } from "vitest";
import { assertPiReaches, piAccess } from "../../src/harnesses/pi/access.ts";
import { createPiHarness, piSettingsFromEnv, type PiSettings } from "../../src/harnesses/pi/index.ts";
import type { ModelAccess } from "../../src/model-access.ts";
import { cleanScratch, fixturePool, gitCheckout, recordingProvider, rule } from "./fixtures.ts";

afterEach(cleanScratch);

const piRule = { ...rule, harness: "pi" as const, model: "deepseek.deepseek-v4-flash" };
const litellm: ModelAccess = { gateway: "litellm", baseUrl: "https://litellm.example", virtualKey: "vk", bearerHelper: "printf iap" };

async function harness(access: ModelAccess = litellm, settings: PiSettings = { thinking: "off" }) {
  const recorder = recordingProvider<PiOptions>();
  const extensionsPool = await fixturePool(["pi-provider-litellm", "pi-subagents"]);
  const skillsPool = await fixturePool(["a", "b"]);
  const checkout = await gitCheckout();
  return { recorder, skillsPool, checkout, pi: createPiHarness({ access, settings, provider: recorder.factory, extensionsPool }) };
}

describe("pi harness", () => {
  it("stages skills, extensions and the gateway's config files in the one config home it exports", async () => {
    const { pi, skillsPool, checkout } = await harness();

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: ["a"] }, checkout });

    const configDir = run.env.PI_CODING_AGENT_DIR!;
    expect(run.mounts).toEqual([{ hostPath: configDir, sandboxPath: configDir }]);
    expect(existsSync(join(configDir, "skills", "a", "SKILL.md"))).toBe(true);
    expect(existsSync(join(configDir, "skills", "b"))).toBe(false);
    expect(existsSync(join(configDir, "extensions", "pi-provider-litellm", "nested", "file.txt"))).toBe(true);
    expect(existsSync(join(configDir, "extensions", "pi-subagents"))).toBe(true);
    // The per-run IAP bearer lands in the seeds, fetched on the host.
    expect(await readFile(join(configDir, "models.json"), "utf8")).toContain('"apiKey": "iap"');
    await run.dispose();
    expect(existsSync(configDir)).toBe(false);
  });

  it("mounts the checkout's instruction files the base ref tracks, read-only at their host path, for pi's upward context walk", async () => {
    const { pi, skillsPool } = await harness();
    const checkout = await gitCheckout({ "AGENTS.md": "project", "CLAUDE.md": "claude", "README.md": "readme" });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, checkout });

    const root = realpathSync(checkout.path);
    expect(run.mounts.slice(1)).toEqual([
      { hostPath: join(root, "AGENTS.md"), sandboxPath: join(root, "AGENTS.md"), readonly: true },
      { hostPath: join(root, "CLAUDE.md"), sandboxPath: join(root, "CLAUDE.md"), readonly: true },
    ]);
    await run.dispose();
  });

  it("never mounts an instruction file the base ref does not track, so the host's local work stays out of the agent's context", async () => {
    const { pi, skillsPool } = await harness();
    const checkout = await gitCheckout({ "README.md": "readme" }, { "AGENTS.override.md": "local only", "AGENTS.md": "uncommitted" });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, checkout });

    expect(run.mounts.slice(1)).toEqual([]);
    await run.dispose();
  });

  it("skips a tracked instruction file the host has deleted", async () => {
    const { pi, skillsPool } = await harness();
    const checkout = await gitCheckout({ "AGENTS.md": "project" });
    await rm(join(checkout.path, "AGENTS.md"));

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, checkout });

    expect(run.mounts.slice(1)).toEqual([]);
    await run.dispose();
  });

  it("names the credentials it hands the sandbox, even those only written to config files, for the records to redact", async () => {
    const { pi, skillsPool, checkout } = await harness();

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, checkout });

    expect(run.secrets).toEqual(["vk", "iap"]);
    await run.dispose();
  });

  it("writes no config files for a gateway pi reaches through env, but still stages the extensions", async () => {
    const { pi, skillsPool, checkout } = await harness({ gateway: "openrouter", apiKey: "sk-or" });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, checkout });

    const configDir = run.env.PI_CODING_AGENT_DIR!;
    expect(existsSync(join(configDir, "models.json"))).toBe(false);
    expect(existsSync(join(configDir, "extensions", "pi-subagents"))).toBe(true);
    await run.dispose();
  });

  it("builds the provider with the gateway's env and model, the thinking level and the relocated sessions dir", async () => {
    const { pi, recorder, skillsPool, checkout } = await harness({ gateway: "openrouter", apiKey: "sk-or" }, { thinking: "low" });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, checkout });
    run.agent({ ...run.env, OPENROUTER_API_KEY: "stale" });

    const configDir = run.env.PI_CODING_AGENT_DIR!;
    expect(recorder.calls[0]).toEqual({
      model: "openrouter/deepseek.deepseek-v4-flash",
      options: {
        env: { PI_CODING_AGENT_DIR: configDir, OPENROUTER_API_KEY: "sk-or" },
        captureSessions: true,
        thinking: "low",
        sessionStorage: { sandboxSessionsDir: join(configDir, "sessions") },
      },
    });
    await run.dispose();
  });

  it("captures the session into the run's transcript directory rather than the operator's pi home", async () => {
    const transcriptDir = "/records/runs/acme/menu/MEN-1/1/transcript";
    const pi = createPiHarness({ access: { gateway: "openrouter", apiKey: "sk-or" }, extensionsPool: await fixturePool(["pi-provider-litellm", "pi-subagents"]) });

    const run = await pi.prepare({ rule: piRule, skills: { pool: await fixturePool([]), names: [] }, checkout: await gitCheckout(), transcriptDir });
    const agent = run.agent({ ...run.env });

    // Before capture, pi's store names the directory the run's session will be written to.
    expect(agent.sessionStorage?.hostSessionFilePath("/repo", "0b1c")).toBe(join(transcriptDir, "--repo--"));
    await run.dispose();
  });

  it("fails on an extension the pool does not have", async () => {
    const skillsPool = await fixturePool([]);
    const pi = createPiHarness({ access: litellm, extensionsPool: await fixturePool(["pi-subagents"]) });

    await expect(pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, checkout: await gitCheckout() })).rejects.toThrow(
      'extensions/pool has no extension "pi-provider-litellm"',
    );
  });

  it("runs on the local sandbox only", async () => {
    expect((await harness()).pi.sandboxes).toEqual(["local"]);
  });
});

describe("piSettingsFromEnv", () => {
  it("defaults AGENT_THINKING to off and validates the value", () => {
    expect(piSettingsFromEnv({}).thinking).toBe("off");
    expect(piSettingsFromEnv({ AGENT_THINKING: "low" }).thinking).toBe("low");
    expect(() => piSettingsFromEnv({ AGENT_THINKING: "extreme" })).toThrow(
      "AGENT_THINKING must be one of off|minimal|low|medium|high|xhigh",
    );
  });
});

describe("piAccess", () => {
  const litellmBase = { gateway: "litellm" as const, baseUrl: "https://litellm.example", virtualKey: "sk-litellm" };
  const seededProvider = (files: Record<string, string>) =>
    (JSON.parse(files["models.json"]!) as { providers: { litellm: Record<string, unknown> } }).providers.litellm;

  it("reaches Anthropic through pi's own provider, pinned by the model prefix", () => {
    expect(piAccess({ gateway: "anthropic", credential: { apiKey: "sk-ant" } }, "claude-sonnet-4-5")).toEqual({
      env: { ANTHROPIC_API_KEY: "sk-ant" },
      files: {},
      model: "anthropic/claude-sonnet-4-5",
    });
  });

  it("reaches OpenRouter through pi's own provider and keeps an already qualified model", () => {
    expect(piAccess({ gateway: "openrouter", apiKey: "sk-or" }, "anthropic/claude-sonnet-4.5")).toEqual({
      env: { OPENROUTER_API_KEY: "sk-or" },
      files: {},
      model: "openrouter/anthropic/claude-sonnet-4.5",
    });
    expect(piAccess({ gateway: "openrouter", apiKey: "sk-or" }, "openrouter/x").model).toBe("openrouter/x");
  });

  it("seeds the litellm extension behind an IAP: bearer as apiKey and Authorization, virtual key as header, nothing in env", () => {
    const reach = piAccess({ ...litellmBase, bearer: "iap" }, "deepseek.deepseek-v4-flash");

    expect(reach.env).toEqual({});
    expect(reach.model).toBe("deepseek.deepseek-v4-flash");
    expect(seededProvider(reach.files)).toEqual({
      baseUrl: "https://litellm.example",
      api: "openai-completions",
      apiKey: "iap",
      // pi sends apiKey as x-api-key on Claude routes (native Messages); the IAP reads only Authorization.
      headers: { "x-litellm-api-key": "Bearer sk-litellm", Authorization: "Bearer iap" },
      skills: { enabled: false },
      mcp: { enabled: false },
    });
    expect(JSON.parse(reach.files["settings.json"]!)).toEqual({
      defaultProvider: "litellm",
      defaultModel: "deepseek.deepseek-v4-flash",
    });
  });

  it("seeds the virtual key as apiKey without an IAP", () => {
    const provider = seededProvider(piAccess(litellmBase, "m").files);

    expect(provider.apiKey).toBe("sk-litellm");
    expect(provider.headers).toBeUndefined();
  });

  it("refuses a Claude subscription token", () => {
    const access = { gateway: "anthropic" as const, credential: { oauthToken: "oat" } };
    expect(() => assertPiReaches(access)).toThrow("pi cannot use CLAUDE_CODE_OAUTH_TOKEN");
    expect(() => assertPiReaches({ gateway: "openrouter", apiKey: "sk-or" })).not.toThrow();
  });
});

/**
 * Lines as `pi -p --mode json` prints them (pi's docs/json.md, "Tool execution events"), with the argument
 * schemas of pi's built-in tools (read, edit, write, grep, find, ls). Sandcastle's own pi parser reads the same
 * `tool_execution_start` event for the tools it types.
 */
function toolStart(toolName: string, args: object): string {
  return JSON.stringify({ type: "tool_execution_start", toolCallId: `call_${toolName}`, toolName, args });
}

describe("pi harness raw lines", () => {
  const parse = (line: string) => createPiHarness({ access: litellm }).parseRawLine(line);

  it("turns a file read into a tool event naming the file", () => {
    expect(parse(toolStart("read", { path: "src/runner.ts", offset: 40, limit: 80 }))).toEqual([{ tool: "Read", text: "src/runner.ts" }]);
  });

  it.each([
    ["edit", { path: "src/board.ts", edits: [{ oldText: "a", newText: "b" }] }, "Edit", "src/board.ts"],
    ["write", { path: "test/board.test.ts", content: "import { it } from 'vitest';\n" }, "Write", "test/board.test.ts"],
    ["grep", { pattern: "parseRawLine", path: "src", glob: "*.ts", ignoreCase: true }, "Grep", "parseRawLine"],
    ["find", { pattern: "**/*.test.ts", path: "packages" }, "Find", "**/*.test.ts"],
    ["ls", { path: "packages/dispatcher/src" }, "Ls", "packages/dispatcher/src"],
  ])("turns a %s call into a tool event naming its file or pattern", (toolName, args, tool, text) => {
    expect(parse(toolStart(toolName, args))).toEqual([{ tool, text }]);
  });

  it("names the working directory for a listing without a path, as pi does", () => {
    expect(parse(toolStart("ls", {}))).toEqual([{ tool: "Ls", text: "." }]);
  });

  it("leaves out the tools Sandcastle already types, so they are not recorded twice", () => {
    expect(parse(toolStart("bash", { command: "npm test", timeout: 120 }))).toEqual([]);
  });

  it.each([
    ["a line that is not JSON", "Warning: extension pi-subagents loaded"],
    ["a truncated line", toolStart("read", { path: "src/a.ts" }).slice(0, 40)],
    ["JSON that is not an object", "null"],
    ["the session header", JSON.stringify({ type: "session", version: 3, id: "0b6d", timestamp: "2026-12-03T14:00:00.000Z", cwd: "/repo" })],
    [
      "the end of a tool call the model streamed (pi runs it later)",
      JSON.stringify({
        type: "message_update",
        assistantMessageEvent: { type: "toolcall_end", contentIndex: 1, toolCall: { type: "toolCall", id: "call_1", name: "read", arguments: { path: "src/a.ts" } } },
      }),
    ],
    [
      "a tool's end",
      JSON.stringify({ type: "tool_execution_end", toolCallId: "call_read", toolName: "read", result: { content: [], details: {} }, isError: false }),
    ],
    ["a tool pi does not ship", toolStart("subagent", { agent: "explorer", task: "map the repo" })],
    ["a file tool without its argument", toolStart("read", { file: "src/a.ts" })],
    ["a file tool without arguments", JSON.stringify({ type: "tool_execution_start", toolCallId: "call_1", toolName: "read" })],
  ])("finds no tool call in %s", (_, line) => {
    expect(parse(line)).toEqual([]);
  });
});
