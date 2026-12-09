import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

/** Model access is mandatory; the board tests below do not care which gateway it is. */
const access = { MODEL_GATEWAY: "anthropic", ANTHROPIC_API_KEY: "sk-ant-test" };
const required = { LINEAR_API_KEY: "lin_api_test", REPO_PATH: "/repo", ...access };

describe("loadConfig", () => {
  it("names every missing required variable", () => {
    expect(() => loadConfig({})).toThrow("LINEAR_API_KEY, REPO_PATH");
  });

  it("defaults to the MEN team, the agent label and a 30 second poll", () => {
    const config = loadConfig(required);

    expect(config.board.kind).toBe("linear");
    if (config.board.kind === "linear") expect(config.board.linear.teamKey).toBe("MEN");
    expect(config.dispatcher.label).toBe("agent");
    expect(config.dispatcher.rules[0]?.promptByLabel).toBeUndefined();
    expect(config.pollIntervalMs).toBe(30_000);
    expect(config.baseBranch).toBe("main");
  });

  it("forks agent branches from the BASE_BRANCH it is given", () => {
    expect(loadConfig({ ...required, BASE_BRANCH: "develop" }).baseBranch).toBe("develop");
  });

  it("rejects a non-positive poll interval", () => {
    expect(() => loadConfig({ ...required, POLL_INTERVAL_SECONDS: "0" })).toThrow("POLL_INTERVAL_SECONDS");
  });

  it("rejects a fractional maximum concurrency", () => {
    expect(() => loadConfig({ ...required, MAX_CONCURRENT: "2.5" })).toThrow("MAX_CONCURRENT must be a positive integer");
  });
});

describe("loadConfig with a GitHub board", () => {
  it("names every missing GitHub and shared variable", () => {
    expect(() => loadConfig({ BOARD: "github" })).toThrow(
      "GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO, GITHUB_PROJECT_NUMBER, REPO_PATH",
    );
  });

  it("parses a GitHub deployment with its own defaults", () => {
    const config = loadConfig({
      BOARD: "github",
      GITHUB_TOKEN: "ghp_test",
      GITHUB_OWNER: "Sy1v4in",
      GITHUB_REPO: "psst",
      GITHUB_PROJECT_NUMBER: "1",
      REPO_PATH: "/repo",
      ...access,
    });

    expect(config.board).toEqual({
      kind: "github",
      github: { token: "ghp_test", owner: "Sy1v4in", repo: "psst", projectNumber: 1, driverField: "Driver" },
    });
    expect(config.dispatcher.label).toBe("ready-for-agent");
    expect(config.dispatcher.rules[0]).toMatchObject({
      trigger: "Ready",
      claim: "In progress",
      success: "In review",
      failure: "Blocked",
    });
    expect(config.dispatcher.rules[0]?.promptByLabel).toMatchObject({
      spec: expect.stringContaining("spec.md"),
      task: expect.stringContaining("task.md"),
    });
  });

  it("honours AGENT_LABEL over the board default", () => {
    const config = loadConfig({
      BOARD: "github",
      GITHUB_TOKEN: "ghp_test",
      GITHUB_OWNER: "Sy1v4in",
      GITHUB_REPO: "psst",
      GITHUB_PROJECT_NUMBER: "1",
      REPO_PATH: "/repo",
      AGENT_LABEL: "custom",
      ...access,
    });

    expect(config.dispatcher.label).toBe("custom");
  });

  it("rejects an unknown board choice", () => {
    expect(() => loadConfig({ ...required, BOARD: "trello" })).toThrow('BOARD must be "linear" or "github", got "trello"');
  });

  it("rejects a non-positive project number", () => {
    expect(() =>
      loadConfig({
        BOARD: "github",
        GITHUB_TOKEN: "ghp_test",
        GITHUB_OWNER: "Sy1v4in",
        GITHUB_REPO: "psst",
        GITHUB_PROJECT_NUMBER: "0",
        REPO_PATH: "/repo",
        ...access,
      }),
    ).toThrow("GITHUB_PROJECT_NUMBER must be a positive integer");
  });
});

describe("loadConfig with a harness", () => {
  it("defaults to the claude harness", () => {
    const config = loadConfig(required);

    expect(config.dispatcher.rules[0]?.harness).toBe("claude");
    expect(Object.keys(config.harnesses)).toEqual(["claude"]);
  });

  it("runs on pi when AGENT_HARNESS=pi, building only that harness", () => {
    const config = loadConfig({ ...required, AGENT_HARNESS: "pi" });

    expect(config.dispatcher.rules[0]?.harness).toBe("pi");
    expect(Object.keys(config.harnesses)).toEqual(["pi"]);
  });

  it("rejects an unknown AGENT_HARNESS value", () => {
    expect(() => loadConfig({ ...required, AGENT_HARNESS: "codex" })).toThrow(
      'AGENT_HARNESS must be one of "claude", "pi", got "codex"',
    );
  });

  it("fails startup on an invalid pi setting only when pi runs", () => {
    expect(() => loadConfig({ ...required, AGENT_HARNESS: "pi", AGENT_THINKING: "extreme" })).toThrow(
      "AGENT_THINKING must be one of off|minimal|low|medium|high|xhigh",
    );
    expect(() => loadConfig({ ...required, AGENT_THINKING: "extreme" })).not.toThrow();
  });
});

describe("loadConfig with model access", () => {
  it("fails startup without a model gateway", () => {
    expect(() => loadConfig({ LINEAR_API_KEY: "lin_api_test", REPO_PATH: "/repo" })).toThrow("MODEL_GATEWAY is required");
  });

  it("refuses at startup a gateway the selected harness cannot reach", () => {
    const subscription = { MODEL_GATEWAY: "anthropic", CLAUDE_CODE_OAUTH_TOKEN: "oat" };
    const env = { LINEAR_API_KEY: "lin_api_test", REPO_PATH: "/repo", ...subscription };

    expect(() => loadConfig({ ...env, AGENT_HARNESS: "pi" })).toThrow("pi cannot use CLAUDE_CODE_OAUTH_TOKEN");
    expect(() => loadConfig(env)).not.toThrow();
  });
});
