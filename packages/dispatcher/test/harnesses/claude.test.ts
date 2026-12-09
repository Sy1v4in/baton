import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeCodeOptions } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it } from "vitest";
import { claudeAccessEnv } from "../../src/harnesses/claude/access.ts";
import { claudeSettingsFromEnv, createClaudeHarness } from "../../src/harnesses/claude/index.ts";
import type { ModelAccess } from "../../src/model-access.ts";
import { cleanScratch, fixturePool, recordingProvider, rule } from "./fixtures.ts";

afterEach(cleanScratch);

const access: ModelAccess = { gateway: "anthropic", credential: { apiKey: "sk-ant" } };

describe("claude harness", () => {
  it("stages the role's skills in a redirected config home the sandbox mounts", async () => {
    const pool = await fixturePool(["a", "b"]);

    const run = await createClaudeHarness({ access }).prepare({ rule, skills: { pool, names: ["a"] } });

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

    const run = await createClaudeHarness({ access, provider: recorder.factory }).prepare({ rule, skills: { pool: "/nowhere", names: [] } });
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

    const run = await createClaudeHarness({ access: litellm, provider: recorder.factory }).prepare({ rule, skills: { pool, names: ["a"] } });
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

    const run = await createClaudeHarness({ access, settings, provider: recorder.factory }).prepare({ rule, skills: { pool: "/nowhere", names: [] } });
    run.agent({});

    expect(settings).toEqual({ modelAliases: { ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-x" } });
    expect(recorder.calls[0]?.options?.env).toEqual({ ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-x", ANTHROPIC_API_KEY: "sk-ant" });
    await run.dispose();
  });

  it("leaves the session store alone when the sandbox did not export the config home (cloud)", async () => {
    const pool = await fixturePool(["a"]);
    const recorder = recordingProvider<ClaudeCodeOptions>();

    const run = await createClaudeHarness({ access, provider: recorder.factory }).prepare({ rule, skills: { pool, names: ["a"] } });
    run.agent({});

    expect(recorder.calls[0]?.options?.sessionStorage).toBeUndefined();
    await run.dispose();
  });

  it("fails on a skill the pool does not have", async () => {
    const pool = await fixturePool(["a"]);

    await expect(createClaudeHarness({ access }).prepare({ rule, skills: { pool, names: ["nope"] } })).rejects.toThrow(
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
