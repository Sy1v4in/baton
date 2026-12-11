import { describe, expect, it } from "vitest";
import { type DispatcherConfig, type Rule, validateConfig } from "../src/rules.ts";

const STATES = ["Backlog", "Ready", "In Progress", "In Review", "Reviewing", "Blocked", "Done"];

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    role: "builder",
    trigger: "Ready",
    claim: "In Progress",
    success: "In Review",
    failure: "Blocked",
    promptFile: "builder.md",
    model: "sonnet",
  harness: "claude",
    ...overrides,
  };
}

function config(rules: Rule[], maxConcurrent = 1): DispatcherConfig {
  return { rules, label: "agent", cloudLabel: "agent:cloud", autopilotLabel: "autopilot", maxConcurrent, doneState: "Done", backlogState: "Backlog" };
}

describe("validateConfig", () => {
  it("accepts chained rules where one success state triggers the next agent", () => {
    const reviewer = rule({ role: "reviewer", trigger: "In Review", claim: "Reviewing", success: "Done" });
    expect(() => validateConfig(config([rule(), reviewer]), STATES)).not.toThrow();
  });

  it("rejects states the board does not have", () => {
    expect(() => validateConfig(config([rule({ success: "Shipped" })]), STATES)).toThrow('unknown state "Shipped"');
  });

  it("rejects a claim state that is also a trigger, which would dispatch claimed cards again", () => {
    const reviewer = rule({ role: "reviewer", trigger: "In Progress", claim: "Reviewing", success: "Done" });
    expect(() => validateConfig(config([rule(), reviewer]), STATES)).toThrow('claim state "In Progress" is a trigger');
  });

  it("rejects a failure state that is a trigger, which would retry failures forever", () => {
    expect(() => validateConfig(config([rule({ failure: "Ready" })]), STATES)).toThrow("retry forever");
  });

  it("rejects a rule whose success state is its own trigger", () => {
    expect(() => validateConfig(config([rule({ success: "Ready" })]), STATES)).toThrow("run forever");
  });

  it("rejects two rules sharing a trigger or a claim state", () => {
    const twin = rule({ role: "twin" });
    expect(() => validateConfig(config([rule(), twin]), STATES)).toThrow(/trigger state "Ready" is used by several rules[\s\S]*claim state "In Progress"/);
  });

  it("rejects a board whose done state is missing", () => {
    expect(() => validateConfig({ ...config([rule()]), doneState: "Shipped" }, STATES)).toThrow('the board has no done state "Shipped"');
  });

  it("rejects a board whose backlog state is missing", () => {
    expect(() => validateConfig({ ...config([rule()]), backlogState: "Icebox" }, STATES)).toThrow('the board has no backlog state "Icebox"');
  });

  it("reports every problem at once", () => {
    const error = captureError(() => validateConfig(config([rule({ success: "Shipped", failure: "Ready" })], 0), STATES));
    expect(error.message.split("\n- ")).toHaveLength(4);
  });
});

function captureError(fn: () => void): Error {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected an error");
}
