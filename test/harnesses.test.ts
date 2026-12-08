import { describe, expect, it } from "vitest";
import { HARNESSES } from "../src/harnesses.ts";

describe("HARNESSES seam", () => {
  it("exposes the wired harnesses with their session fields and config envs", () => {
    expect(Object.keys(HARNESSES)).toEqual(["claude", "pi"]);
    expect(HARNESSES.claude).toMatchObject({
      skills: { configEnv: "CLAUDE_CONFIG_DIR" },
      sessionStorage: { field: "sandboxProjectsDir" },
    });
    expect(HARNESSES.pi).toMatchObject({
      skills: { configEnv: "PI_CODING_AGENT_DIR" },
      sessionStorage: { field: "sandboxSessionsDir" },
    });
  });

  it("stages skills and reads transcripts under the same config dir", () => {
    for (const { skills, sessionStorage } of Object.values(HARNESSES)) {
      const configDir = skills.configDir("/tmp/root");
      expect(skills.skillsDir(configDir).startsWith(configDir)).toBe(true);
      expect(sessionStorage.dir(configDir).startsWith(configDir)).toBe(true);
    }
  });

  it("keeps session capture on for every harness (retry resume depends on it)", () => {
    for (const descriptor of Object.values(HARNESSES)) expect(descriptor.captureSessions).toBe(true);
  });

  it("only lets claude parse usage back from the transcript", () => {
    expect(HARNESSES.claude.parseUsage).toBe(true);
    expect(HARNESSES.pi.parseUsage).toBe(false);
  });

  it("accepts a thinking level only for pi, mirroring the provider's option", () => {
    expect(HARNESSES.pi.thinking).toBe(true);
    expect(HARNESSES.claude.thinking).toBe(false);
  });

  it("stages vendored extensions and litellm seeds only for pi", () => {
    expect(HARNESSES.claude.extensions).toBeUndefined();
    expect(HARNESSES.claude.seeds).toBeUndefined();
    expect(HARNESSES.pi.extensions).toMatchObject({ entries: ["pi-provider-litellm", "pi-subagents"] });
    expect(HARNESSES.pi.extensions?.dir("/tmp/root")).toBe("/tmp/root/extensions");
    expect(HARNESSES.pi.seeds).toBe("litellm");
  });
});
