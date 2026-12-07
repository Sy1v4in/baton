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

  it("defaults to the MEN team, the agent label and a 30 second poll", () => {
    const config = loadConfig(required);

    expect(config.linear.teamKey).toBe("MEN");
    expect(config.dispatcher.label).toBe("agent");
    expect(config.pollIntervalMs).toBe(30_000);
  });

  it("rejects a non-positive poll interval", () => {
    expect(() => loadConfig({ ...required, POLL_INTERVAL_SECONDS: "0" })).toThrow("POLL_INTERVAL_SECONDS");
  });
});
