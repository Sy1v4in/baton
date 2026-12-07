import { describe, expect, it } from "vitest";
import { promptFor } from "../src/runner.ts";
import type { Rule } from "../src/rules.ts";

const rule: Rule = {
  role: "builder",
  trigger: "Ready",
  claim: "In progress",
  success: "In review",
  failure: "Blocked",
  promptFile: "builder.md",
  model: "sonnet",
  promptByLabel: { spec: "spec.md", task: "task.md" },
};

describe("promptFor", () => {
  it("picks the prompt mapped to a card label", () => {
    expect(promptFor(rule, ["ready-for-agent", "task"])).toBe("task.md");
    expect(promptFor(rule, ["spec"])).toBe("spec.md");
  });

  it("falls back to the rule prompt when no label matches or nothing is mapped", () => {
    expect(promptFor(rule, ["ready-for-agent"])).toBe("builder.md");
    expect(promptFor({ ...rule, promptByLabel: undefined }, ["task"])).toBe("builder.md");
  });
});
