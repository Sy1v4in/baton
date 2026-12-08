import { describe, expect, it } from "vitest";
import { bearerToken, promptFor } from "../src/runner.ts";
import type { Rule } from "../src/rules.ts";

const rule: Rule = {
  role: "builder",
  trigger: "Ready",
  claim: "In progress",
  success: "In review",
  failure: "Blocked",
  promptFile: "builder.md",
  model: "sonnet",
  harness: "claude",
  promptByLabel: { spec: "spec.md", task: "task.md" },
};

describe("bearerToken", () => {
  it("returns the trimmed stdout of a host credential helper, or nothing when it is empty", async () => {
    expect(await bearerToken("printf '  a+bearer\n'")).toBe("a+bearer");
    expect(await bearerToken("printf ''")).toBeUndefined();
  });
});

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
