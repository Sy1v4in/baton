import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PiOptions } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it } from "vitest";
import { assertPiReaches, piAccess } from "../../src/harnesses/pi/access.ts";
import { createPiHarness, piSettingsFromEnv, type PiSettings } from "../../src/harnesses/pi/index.ts";
import type { ModelAccess } from "../../src/model-access.ts";
import { cleanScratch, fixturePool, recordingProvider, rule } from "./fixtures.ts";

afterEach(cleanScratch);

const piRule = { ...rule, harness: "pi" as const, model: "deepseek.deepseek-v4-flash" };
const litellm: ModelAccess = { gateway: "litellm", baseUrl: "https://litellm.example", virtualKey: "vk", bearerHelper: "printf iap" };

async function harness(access: ModelAccess = litellm, settings: PiSettings = { thinking: "off" }) {
  const recorder = recordingProvider<PiOptions>();
  const extensionsPool = await fixturePool(["pi-provider-litellm", "pi-subagents"]);
  const skillsPool = await fixturePool(["a", "b"]);
  return { recorder, skillsPool, pi: createPiHarness({ access, settings, provider: recorder.factory, extensionsPool }) };
}

describe("pi harness", () => {
  it("stages skills, extensions and the gateway's config files in the one config home it exports", async () => {
    const { pi, skillsPool } = await harness();

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: ["a"] } });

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

  it("names the credentials it hands the sandbox, even those only written to config files, for the records to redact", async () => {
    const { pi, skillsPool } = await harness();

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] } });

    expect(run.secrets).toEqual(["vk", "iap"]);
    await run.dispose();
  });

  it("writes no config files for a gateway pi reaches through env, but still stages the extensions", async () => {
    const { pi, skillsPool } = await harness({ gateway: "openrouter", apiKey: "sk-or" });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] } });

    const configDir = run.env.PI_CODING_AGENT_DIR!;
    expect(existsSync(join(configDir, "models.json"))).toBe(false);
    expect(existsSync(join(configDir, "extensions", "pi-subagents"))).toBe(true);
    await run.dispose();
  });

  it("builds the provider with the gateway's env and model, the thinking level and the relocated sessions dir", async () => {
    const { pi, recorder, skillsPool } = await harness({ gateway: "openrouter", apiKey: "sk-or" }, { thinking: "low" });

    const run = await pi.prepare({ rule: piRule, skills: { pool: skillsPool, names: [] } });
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

  it("fails on an extension the pool does not have", async () => {
    const skillsPool = await fixturePool([]);
    const pi = createPiHarness({ access: litellm, extensionsPool: await fixturePool(["pi-subagents"]) });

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
