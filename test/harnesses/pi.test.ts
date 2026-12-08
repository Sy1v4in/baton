import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PiOptions } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it } from "vitest";
import { assertPiReaches, piAccess } from "../../src/harnesses/pi/access.ts";
import { createPiHarness, piSettingsFromEnv, type PiSettings } from "../../src/harnesses/pi/index.ts";
import { cleanScratch, fixturePool, recordingProvider, rule } from "./fixtures.ts";

afterEach(cleanScratch);

const piRule = { ...rule, harness: "pi" as const, model: "deepseek.deepseek-v4-flash" };
const litellm = { baseUrl: "https://litellm.example", headers: { "x-litellm-api-key": "vkey" } };

async function harness(settings: PiSettings = { thinking: "off" }) {
  const recorder = recordingProvider<PiOptions>();
  const extensionsPool = await fixturePool(["pi-provider-litellm", "pi-subagents"]);
  const skillsPool = await fixturePool(["a", "b"]);
  return { recorder, skillsPool, pi: createPiHarness(settings, { provider: recorder.factory, extensionsPool }) };
}

async function readModels(configDir: string): Promise<Record<string, unknown>> {
  const models = JSON.parse(await readFile(join(configDir, "models.json"), "utf8")) as {
    providers: { litellm: Record<string, unknown> };
  };
  return models.providers.litellm;
}

describe("pi harness", () => {
  it("stages skills, extensions and litellm seeds in the one config home it exports", async () => {
    const { pi, skillsPool } = await harness({ thinking: "off", litellm });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: ["a"] } });

    const configDir = run.env.PI_CODING_AGENT_DIR!;
    expect(run.mounts).toEqual([{ hostPath: configDir, sandboxPath: configDir }]);
    expect(existsSync(join(configDir, "skills", "a", "SKILL.md"))).toBe(true);
    expect(existsSync(join(configDir, "skills", "b"))).toBe(false);
    expect(existsSync(join(configDir, "extensions", "pi-provider-litellm", "nested", "file.txt"))).toBe(true);
    expect(existsSync(join(configDir, "extensions", "pi-subagents"))).toBe(true);
    expect(JSON.parse(await readFile(join(configDir, "settings.json"), "utf8"))).toEqual({
      defaultProvider: "litellm",
      defaultModel: "deepseek.deepseek-v4-flash",
    });
    await run.dispose();
    expect(existsSync(configDir)).toBe(false);
  });

  it("registers the litellm provider with the fresh bearer and the gateway headers", async () => {
    const { pi, skillsPool } = await harness({ thinking: "off", litellm });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, bearer: "iap-bearer" });

    expect(await readModels(run.env.PI_CODING_AGENT_DIR!)).toEqual({
      baseUrl: "https://litellm.example",
      api: "openai-completions",
      apiKey: "iap-bearer",
      headers: { "x-litellm-api-key": "vkey" },
      skills: { enabled: false },
      mcp: { enabled: false },
    });
    await run.dispose();
  });

  it("omits the apiKey when no bearer is available and keeps the headers", async () => {
    const { pi, skillsPool } = await harness({ thinking: "off", litellm });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] } });

    const provider = await readModels(run.env.PI_CODING_AGENT_DIR!);
    expect(provider.apiKey).toBeUndefined();
    expect(provider.headers).toEqual({ "x-litellm-api-key": "vkey" });
    await run.dispose();
  });

  it("writes no seeds without a gateway but still stages the extensions", async () => {
    const { pi, skillsPool } = await harness();

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] } });

    const configDir = run.env.PI_CODING_AGENT_DIR!;
    expect(existsSync(join(configDir, "models.json"))).toBe(false);
    expect(existsSync(join(configDir, "extensions", "pi-subagents"))).toBe(true);
    await run.dispose();
  });

  it("builds the provider with the thinking level, the bearer and the relocated sessions dir", async () => {
    const { pi, recorder, skillsPool } = await harness({ thinking: "low" });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] }, bearer: "fresh" });
    run.agent({ ...run.env, OPENROUTER_API_KEY: "sk-or" });

    const configDir = run.env.PI_CODING_AGENT_DIR!;
    expect(recorder.calls[0]).toEqual({
      model: "deepseek.deepseek-v4-flash",
      options: {
        env: { PI_CODING_AGENT_DIR: configDir, OPENROUTER_API_KEY: "sk-or", ANTHROPIC_AUTH_TOKEN: "fresh" },
        captureSessions: true,
        thinking: "low",
        sessionStorage: { sandboxSessionsDir: join(configDir, "sessions") },
      },
    });
    await run.dispose();
  });

  it("fails on an extension the pool does not have", async () => {
    const skillsPool = await fixturePool([]);
    const pi = createPiHarness({ thinking: "off" }, { extensionsPool: await fixturePool(["pi-subagents"]) });

    await expect(pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] } })).rejects.toThrow(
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

  it("reads LITELLM_* and falls back on the gateway ANTHROPIC_*", () => {
    expect(piSettingsFromEnv({ ANTHROPIC_BASE_URL: "https://litellm.example", LITELLM_API_KEY: "vkey" }).litellm).toEqual({
      baseUrl: "https://litellm.example",
      apiKey: "vkey",
      headers: { "x-litellm-api-key": "vkey" },
    });
  });

  it("prefers LITELLM_BASE_URL and a JSON LITELLM_HEADERS over the defaults", () => {
    const settings = piSettingsFromEnv({
      LITELLM_BASE_URL: "https://other.example",
      LITELLM_HEADERS: '{"x-litellm-api-key":"other","x-extra":"1"}',
    });

    expect(settings.litellm).toEqual({
      baseUrl: "https://other.example",
      apiKey: "other",
      headers: { "x-litellm-api-key": "other", "x-extra": "1" },
    });
  });

  it("has no gateway without a base URL", () => {
    expect(piSettingsFromEnv({}).litellm).toBeUndefined();
  });

  it("parses Claude-style custom headers with spaces in the value", () => {
    const settings = piSettingsFromEnv({
      LITELLM_BASE_URL: "https://litellm.example",
      ANTHROPIC_CUSTOM_HEADERS: "x-litellm-api-key: Bearer sk-litellm-abc",
    });

    expect(settings.litellm).toEqual({
      baseUrl: "https://litellm.example",
      apiKey: "Bearer sk-litellm-abc",
      headers: { "x-litellm-api-key": "Bearer sk-litellm-abc" },
    });
  });

  it("lets a JSON LITELLM_HEADERS override the Claude-style fallback", () => {
    const settings = piSettingsFromEnv({
      LITELLM_BASE_URL: "https://litellm.example",
      ANTHROPIC_CUSTOM_HEADERS: "x-litellm-api-key: Bearer sk-litellm-abc",
      LITELLM_HEADERS: '{"x-litellm-api-key":"vkey-json"}',
    });

    expect(settings.litellm?.headers).toEqual({ "x-litellm-api-key": "vkey-json" });
    expect(settings.litellm?.apiKey).toBe("vkey-json");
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

  it("seeds the litellm extension behind an IAP: bearer as apiKey, virtual key as header, nothing in env", () => {
    const reach = piAccess({ ...litellmBase, bearer: "iap" }, "deepseek.deepseek-v4-flash");

    expect(reach.env).toEqual({});
    expect(reach.model).toBe("deepseek.deepseek-v4-flash");
    expect(seededProvider(reach.files)).toEqual({
      baseUrl: "https://litellm.example",
      api: "openai-completions",
      apiKey: "iap",
      headers: { "x-litellm-api-key": "Bearer sk-litellm" },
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
