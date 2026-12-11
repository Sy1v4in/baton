import { readFileSync } from "node:fs";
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

    expect(config.board.id).toBe("linear:MEN");
    expect(config.board.description).toBe("Linear team MEN");
    expect(config.dispatcher.rules[0]).toMatchObject({ claim: "In Progress", success: "In Review" });
    expect(config.board.labels).toEqual({ delegated: "agent", autopilot: "autopilot", cloud: "agent:cloud" });
    expect(config.dispatcher.doneState).toBe("Done");
    expect(config.dispatcher.backlogState).toBe("Backlog");
    expect(config.dispatcher).not.toHaveProperty("label");
    expect(config.pollIntervalMs).toBe(30_000);
    expect(config.baseBranch).toBe("main");
  });

  it("reads the board's autopilot and cloud labels from AUTOPILOT_LABEL and CLOUD_LABEL", () => {
    expect(loadConfig({ ...required, AUTOPILOT_LABEL: "chain", CLOUD_LABEL: "remote" }).board.labels).toEqual({
      delegated: "agent",
      autopilot: "chain",
      cloud: "remote",
    });
  });

  it("gives the builder one prompt, driving /implement, for every card", () => {
    const builder = loadConfig(required).dispatcher.rules[0];

    expect(builder).not.toHaveProperty("promptByLabel");
    const prompt = readFileSync(builder?.promptFile ?? "", "utf8");
    expect(prompt).toContain("`/implement` skill");
    expect(prompt).not.toContain("/implement-spec");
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

  it("hands the records the gateway credential to redact", () => {
    expect(loadConfig(required).secrets).toEqual(["sk-ant-test"]);
    expect(
      loadConfig({ ...required, MODEL_GATEWAY: "litellm", LITELLM_BASE_URL: "https://litellm.example", LITELLM_API_KEY: "sk-litellm-vk" }).secrets,
    ).toEqual(["sk-litellm-vk"]);
  });

  it("keeps the records in the user's data directory and posts no run links by default", () => {
    const config = loadConfig({ ...required, XDG_DATA_HOME: "/data" });

    expect(config.recordsDir).toBe("/data/baton");
    expect(config.dashboardUrl).toBeUndefined();
  });

  it("reads the records directory and the dashboard URL it is given", () => {
    const config = loadConfig({ ...required, RECORDS_DIR: "/records", DASHBOARD_URL: "http://localhost:4300" });

    expect(config.recordsDir).toBe("/records");
    expect(config.dashboardUrl).toBe("http://localhost:4300");
  });

  it("rejects a dashboard URL that is not an http(s) URL", () => {
    expect(() => loadConfig({ ...required, DASHBOARD_URL: "localhost:4300" })).toThrow("DASHBOARD_URL must be an http(s) URL");
  });

  it("hands publishing the GitHub token whatever the board, and none when it is unset", () => {
    expect(loadConfig({ ...required, GITHUB_TOKEN: "ghp_test" }).githubToken).toBe("ghp_test");
    expect(loadConfig(required).githubToken).toBeUndefined();
  });

  it("names a Linear board after its team", () => {
    expect(loadConfig({ ...required, LINEAR_TEAM_KEY: "OPS" }).board.id).toBe("linear:OPS");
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

    expect(config.board.id).toBe("github:Sy1v4in/projects/1");
    expect(config.board.description).toBe("GitHub project #1 on Sy1v4in/psst");
    expect(config.board.labels.delegated).toBe("ready-for-agent");
    expect(config.dispatcher.rules[0]).toMatchObject({
      trigger: "Ready",
      claim: "In progress",
      success: "In review",
      failure: "Blocked",
    });
    expect(config.dispatcher.doneState).toBe("Done");
    expect(config.dispatcher.backlogState).toBe("Backlog");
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

    expect(config.board.labels.delegated).toBe("custom");
  });

  it("rejects an unknown board choice", () => {
    expect(() => loadConfig({ ...required, BOARD: "trello" })).toThrow('BOARD must be one of "linear", "github", got "trello"');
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
