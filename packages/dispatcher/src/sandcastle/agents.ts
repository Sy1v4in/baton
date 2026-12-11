import { type AgentProvider, claudeCode, pi } from "@ai-hero/sandcastle";
import type { AgentLaunch } from "../harnesses/harness.ts";

/** Sandcastle's provider factories, injectable so tests can observe the options a launch maps to. */
export type AgentProviders = { claudeCode: typeof claudeCode; pi: typeof pi };

/**
 * The Sandcastle provider for a harness's launch, in a sandbox that exports `sandboxEnv`. The launch's env wins over
 * the sandbox's: the model access was chosen at startup. Sessions are always captured, and a side of the session store
 * the launch leaves out keeps Sandcastle's default. Only option names are spelled here: every decision is the harness's.
 */
export function agentFor(launch: AgentLaunch, sandboxEnv: Record<string, string>, providers: AgentProviders = { claudeCode, pi }): AgentProvider {
  const env = { ...sandboxEnv, ...launch.env };
  const { sandboxDir, hostDir } = launch.sessions;
  switch (launch.harness) {
    case "claude":
      return providers.claudeCode(launch.model, {
        env,
        captureSessions: true,
        ...sessionStorage({ sandboxProjectsDir: sandboxDir, hostProjectsDir: hostDir }),
      });
    case "pi":
      return providers.pi(launch.model, {
        env,
        captureSessions: true,
        thinking: launch.thinking,
        ...sessionStorage({ sandboxSessionsDir: sandboxDir, hostSessionsDir: hostDir }),
      });
  }
}

/** The `sessionStorage` option with only the directories given, or no option at all when none is. */
function sessionStorage<K extends string>(dirs: Record<K, string | undefined>): { sessionStorage?: Partial<Record<K, string>> } {
  const given = Object.fromEntries(Object.entries(dirs).filter(([, dir]) => dir !== undefined)) as Partial<Record<K, string>>;
  return Object.keys(given).length > 0 ? { sessionStorage: given } : {};
}
