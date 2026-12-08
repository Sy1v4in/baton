import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeCodeOptions } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeHarness } from "../../src/harnesses/claude/index.ts";
import { cleanScratch, fixturePool, recordingProvider, rule } from "./fixtures.ts";

afterEach(cleanScratch);

describe("claude harness", () => {
  it("stages the role's skills in a redirected config home the sandbox mounts", async () => {
    const pool = await fixturePool(["a", "b"]);

    const run = await createClaudeHarness().prepare({ rule, skills: { pool, names: ["a"] } });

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

    const run = await createClaudeHarness(recorder.factory).prepare({ rule, skills: { pool: "/nowhere", names: [] } });
    run.agent({ ANTHROPIC_API_KEY: "k" });

    expect(run.mounts).toEqual([]);
    expect(run.env).toEqual({});
    expect(recorder.calls[0]?.options).toEqual({ env: { ANTHROPIC_API_KEY: "k" }, captureSessions: true });
    await run.dispose();
  });

  it("points session capture at the exported config home and hands the bearer to the agent", async () => {
    const pool = await fixturePool(["a"]);
    const recorder = recordingProvider<ClaudeCodeOptions>();

    const run = await createClaudeHarness(recorder.factory).prepare({ rule, skills: { pool, names: ["a"] }, bearer: "fresh" });
    run.agent({ ...run.env, ANTHROPIC_AUTH_TOKEN: "stale" });

    const configDir = run.env.CLAUDE_CONFIG_DIR!;
    expect(recorder.calls[0]).toEqual({
      model: "sonnet",
      options: {
        env: { CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_AUTH_TOKEN: "fresh" },
        captureSessions: true,
        sessionStorage: { sandboxProjectsDir: join(configDir, "projects") },
      },
    });
    await run.dispose();
  });

  it("leaves the session store alone when the sandbox did not export the config home (cloud)", async () => {
    const pool = await fixturePool(["a"]);
    const recorder = recordingProvider<ClaudeCodeOptions>();

    const run = await createClaudeHarness(recorder.factory).prepare({ rule, skills: { pool, names: ["a"] } });
    run.agent({});

    expect(recorder.calls[0]?.options?.sessionStorage).toBeUndefined();
    await run.dispose();
  });

  it("fails on a skill the pool does not have", async () => {
    const pool = await fixturePool(["a"]);

    await expect(createClaudeHarness().prepare({ rule, skills: { pool, names: ["nope"] } })).rejects.toThrow(
      'skills/pool has no skill "nope"',
    );
  });

  it("runs on both sandbox targets", () => {
    expect(createClaudeHarness().sandboxes).toEqual(["local", "cloud"]);
  });
});
