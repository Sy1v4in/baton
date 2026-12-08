import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const required = { LINEAR_API_KEY: "lin_api_test", REPO_PATH: "/repo" };

describe("loadConfig", () => {
  it("names every missing required variable", () => {
    expect(() => loadConfig({})).toThrow("LINEAR_API_KEY, REPO_PATH");
  });

  it("forwards only model settings to the agent, never the board's API key", () => {
    const config = loadConfig({
      ...required,
      ANTHROPIC_BASE_URL: "https://gateway.example",
      ANTHROPIC_CUSTOM_HEADERS: "x-api-key: secret",
      GH_TOKEN: "ghp_test",
    });

    expect(config.agentEnv).toEqual({
      ANTHROPIC_BASE_URL: "https://gateway.example",
      ANTHROPIC_CUSTOM_HEADERS: "x-api-key: secret",
    });
  });

  it("exposes a host credential helper without forwarding it to the agent", () => {
    const config = loadConfig({
      ...required,
      ANTHROPIC_BASE_URL: "https://litellm.example",
      ANTHROPIC_AUTH_TOKEN_HELPER: "gcloud auth print-identity-token --audiences=x",
    });

    expect(config.authTokenHelper).toBe("gcloud auth print-identity-token --audiences=x");
    expect(config.agentEnv).toEqual({ ANTHROPIC_BASE_URL: "https://litellm.example" });
  });

  it("defaults to the MEN team, the agent label and a 30 second poll", () => {
    const config = loadConfig(required);

    expect(config.board.kind).toBe("linear");
    if (config.board.kind === "linear") expect(config.board.linear.teamKey).toBe("MEN");
    expect(config.dispatcher.label).toBe("agent");
    expect(config.dispatcher.rules[0]?.promptByLabel).toBeUndefined();
    expect(config.pollIntervalMs).toBe(30_000);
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

  it("never forwards board credentials to the agent", () => {
    const config = loadConfig({
      BOARD: "github",
      GITHUB_TOKEN: "ghp_test",
      GITHUB_OWNER: "Sy1v4in",
      GITHUB_REPO: "psst",
      GITHUB_PROJECT_NUMBER: "1",
      REPO_PATH: "/repo",
      ANTHROPIC_BASE_URL: "https://gateway.example",
    });

    expect(config.agentEnv).toEqual({ ANTHROPIC_BASE_URL: "https://gateway.example" });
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
      }),
    ).toThrow("GITHUB_PROJECT_NUMBER must be a positive integer");
  });
});

describe("loadConfig with a harness", () => {
  it("defaults to the claude harness and forwards its model env", () => {
    const config = loadConfig({ ...required, ANTHROPIC_API_KEY: "sk-ant-test" });

    expect(config.dispatcher.rules[0]?.harness).toBe("claude");
    expect(config.agentEnv).toEqual({ ANTHROPIC_API_KEY: "sk-ant-test" });
  });

  it("runs on pi when AGENT_HARNESS=pi, forwarding only pi's env keys", () => {
    const config = loadConfig({
      ...required,
      AGENT_HARNESS: "pi",
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: "https://gateway.example",
    });

    expect(config.dispatcher.rules[0]?.harness).toBe("pi");
    expect(config.agentEnv).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: "https://gateway.example",
    });
  });

  it("forwards pi's own credential env (openrouter) but not unwired providers", () => {
    const config = loadConfig({
      ...required,
      AGENT_HARNESS: "pi",
      OPENROUTER_API_KEY: "sk-or-test",
      OPENAI_API_KEY: "sk-openai-test",
    });

    expect(config.agentEnv).toEqual({ OPENROUTER_API_KEY: "sk-or-test" });
  });

  it("ignores env vars of harnesses that are not wired at all", () => {
    const config = loadConfig({ ...required, AGENT_HARNESS: "pi", OPENAI_API_KEY: "sk-openai-test" });

    expect(config.agentEnv).toEqual({});
  });

  it("rejects env credentials belonging to a wired but unselected harness", () => {
    expect(() =>
      loadConfig({ ...required, AGENT_HARNESS: "pi", ANTHROPIC_DEFAULT_SONNET_MODEL: "sonnet" }),
    ).toThrow(/AGENT_HARNESS=pi but environment has credentials for another harness: ANTHROPIC_DEFAULT_SONNET_MODEL/);
  });

  it("allows env keys shared between harnesses", () => {
    expect(() => loadConfig({ ...required, AGENT_HARNESS: "pi", ANTHROPIC_API_KEY: "sk-ant-test" })).not.toThrow();
  });

  it("rejects an unknown AGENT_HARNESS value", () => {
    expect(() => loadConfig({ ...required, AGENT_HARNESS: "codex" })).toThrow(
      'AGENT_HARNESS must be one of "claude", "pi", got "codex"',
    );
  });

  it("defaults AGENT_THINKING to off and validates the value", () => {
    expect(loadConfig(required).thinking).toBe("off");
    expect(loadConfig({ ...required, AGENT_THINKING: "low" }).thinking).toBe("low");
    expect(() => loadConfig({ ...required, AGENT_THINKING: "extreme" })).toThrow(
      "AGENT_THINKING must be one of off|minimal|low|medium|high|xhigh",
    );
  });
});

describe("loadConfig with litellm config", () => {
  it("reads LITELLM_* and falls back on the gateway ANTHROPIC_*", () => {
    const config = loadConfig({ ...required, ANTHROPIC_BASE_URL: "https://litellm.example", LITELLM_API_KEY: "vkey" });

    expect(config.litellm).toEqual({
      baseUrl: "https://litellm.example",
      apiKey: "vkey",
      headers: { "x-litellm-api-key": "vkey" },
    });
  });

  it("prefers LITELLM_BASE_URL and a JSON LITELLM_HEADERS over the defaults", () => {
    const config = loadConfig({
      ...required,
      LITELLM_BASE_URL: "https://other.example",
      LITELLM_HEADERS: '{"x-litellm-api-key":"other","x-extra":"1"}',
    });

    expect(config.litellm).toEqual({
      baseUrl: "https://other.example",
      apiKey: "other",
      headers: { "x-litellm-api-key": "other", "x-extra": "1" },
    });
  });

  it("stays undefined without a gateway base URL", () => {
    expect(loadConfig(required).litellm).toBeUndefined();
  });
});

describe("loadConfig litellm headers fallback", () => {
  it("parses Claude-style custom headers with spaces in the value", () => {
    const config = loadConfig({
      ...required,
      LITELLM_BASE_URL: "https://litellm.example",
      ANTHROPIC_CUSTOM_HEADERS: "x-litellm-api-key: Bearer sk-litellm-abc",
    });

    expect(config.litellm).toEqual({
      baseUrl: "https://litellm.example",
      apiKey: "Bearer sk-litellm-abc",
      headers: { "x-litellm-api-key": "Bearer sk-litellm-abc" },
    });
  });

  it("lets a JSON LITELLM_HEADERS override the Claude-style fallback", () => {
    const config = loadConfig({
      ...required,
      LITELLM_BASE_URL: "https://litellm.example",
      ANTHROPIC_CUSTOM_HEADERS: "x-litellm-api-key: Bearer sk-litellm-abc",
      LITELLM_HEADERS: '{"x-litellm-api-key":"vkey-json"}',
    });

    expect(config.litellm?.headers).toEqual({ "x-litellm-api-key": "vkey-json" });
    expect(config.litellm?.apiKey).toBe("vkey-json");
  });
});
