import { describe, expect, it } from "vitest";
import { type DispatcherConfig, type Rule, validateConfig } from "../src/rules.ts";

const STATES = ["Backlog", "Ready", "Next", "In Progress", "In Review", "Reviewing", "Blocked", "Done"];

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    role: "builder",
    trigger: "Next",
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
  return { rules, maxConcurrent, doneState: "Done", waitingState: "Ready" };
}

describe("validateConfig", () => {
  it("accepts chained rules where one success state triggers the next agent", () => {
    const reviewer = rule({ role: "reviewer", trigger: "In Review", claim: "Reviewing", success: "Done" });
    expect(() => validateConfig(config([rule(), reviewer]), STATES)).not.toThrow();
  });

  it("rejects states the board does not have", () => {
    expect(() => validateConfig(config([rule({ success: "Shipped" })]), STATES)).toThrow('unknown state "Shipped"');
  });

  it("refuses a board without the Next state, the builder's trigger", () => {
    const withoutNext = STATES.filter((state) => state !== "Next");
    expect(() => validateConfig(config([rule()]), withoutNext)).toThrow('unknown state "Next"');
  });

  it("rejects a claim state that is also a trigger, which would dispatch claimed cards again", () => {
    const reviewer = rule({ role: "reviewer", trigger: "In Progress", claim: "Reviewing", success: "Done" });
    expect(() => validateConfig(config([rule(), reviewer]), STATES)).toThrow('claim state "In Progress" is a trigger');
  });

  it("rejects a failure state that is a trigger, which would retry failures forever", () => {
    expect(() => validateConfig(config([rule({ failure: "Next" })]), STATES)).toThrow("retry forever");
  });

  it("rejects a rule whose success state is its own trigger", () => {
    expect(() => validateConfig(config([rule({ success: "Next" })]), STATES)).toThrow("run forever");
  });

  it("rejects two rules sharing a trigger or a claim state", () => {
    const twin = rule({ role: "twin" });
    expect(() => validateConfig(config([rule(), twin]), STATES)).toThrow(/trigger state "Next" is used by several rules[\s\S]*claim state "In Progress"/);
  });

  it("rejects a board whose done state is missing", () => {
    expect(() => validateConfig({ ...config([rule()]), doneState: "Shipped" }, STATES)).toThrow('the board has no done state "Shipped"');
  });

  it("rejects a board whose waiting state is missing", () => {
    expect(() => validateConfig({ ...config([rule()]), waitingState: "Icebox" }, STATES)).toThrow('the board has no waiting state "Icebox"');
  });

  it("reports every problem at once", () => {
    const error = captureError(() => validateConfig(config([rule({ success: "Shipped", failure: "Next" })], 0), STATES));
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
