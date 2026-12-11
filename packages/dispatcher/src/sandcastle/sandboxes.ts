import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxProvider } from "@ai-hero/sandcastle";
import type { SandboxExtras } from "../harnesses/harness.ts";
import type { SandboxTarget } from "../rules.ts";

/** What one run needs from a sandbox target: the provider, extra agent env, and cleanup once the run is over. */
export type PreparedSandbox = {
  provider: SandboxProvider;
  agentEnv?: Record<string, string>;
  dispose?: () => Promise<void>;
};

export type SandboxFactories = Record<SandboxTarget, (extras: SandboxExtras) => Promise<PreparedSandbox>>;

export const defaultSandboxes: SandboxFactories = {
  local: async (extras: SandboxExtras) => {
    // Claude Code writes to /tmp/claude-<uid> unless told otherwise, and native sandboxes keep /tmp
    // read-only, so each run gets its own writable temp dir. Mounts must use the resolved host path.
    const tmp = await realpath(await mkdtemp(join(tmpdir(), "kanban-agent-")));
    const mounts = [{ hostPath: tmp, sandboxPath: tmp }, ...extras.mounts];
    const provider =
      process.platform === "darwin"
        ? (await import("@ai-hero/sandcastle/sandboxes/seatbelt")).seatbelt({ mounts })
        : (await import("@ai-hero/sandcastle/sandboxes/bwrap")).bwrap({ mounts });
    return {
      provider,
      agentEnv: { CLAUDE_CODE_TMPDIR: tmp, ...extras.env },
      dispose: () => rm(tmp, { recursive: true, force: true }),
    };
  },
  cloud: async () => {
    // The cloud sandbox cannot mount host paths, so staged skills (extras) are ignored.
    const { e2b } = await import("@ai-hero/sandcastle/sandboxes/e2b");
    return { provider: e2b({ template: "claude" }) };
  },
};
