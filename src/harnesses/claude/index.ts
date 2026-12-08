import { join } from "node:path";
import { claudeCode } from "@ai-hero/sandcastle";
import type { Harness, HarnessModule } from "../harness.ts";
import { copyPoolEntries, stageConfigHome } from "../staging.ts";

/** Model-access env the Claude Code CLI understands. */
export const CLAUDE_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

const CONFIG_ENV = "CLAUDE_CONFIG_DIR";

/** Claude Code on Sandcastle. The provider factory is injectable so tests can observe its options. */
export function createClaudeHarness(provider: typeof claudeCode = claudeCode): Harness {
  return {
    name: "claude",
    sandboxes: ["local", "cloud"],
    async prepare({ rule, skills, bearer }) {
      // Without skills there is nothing to stage: Claude keeps its default home inside the sandbox.
      const home =
        skills.names.length > 0
          ? await stageConfigHome((root) => copyPoolEntries(skills.pool, skills.names, join(root, ".claude", "skills"), "skill"))
          : undefined;
      const env: Record<string, string> = home ? { [CONFIG_ENV]: join(home.root, ".claude") } : {};
      return {
        mounts: home ? [{ hostPath: home.root, sandboxPath: home.root }] : [],
        env,
        agent(env) {
          const agentEnv = bearer ? { ...env, ANTHROPIC_AUTH_TOKEN: bearer } : env;
          // A redirected config home moves the transcripts with it: point the capture there, or Sandcastle
          // fails to find the session file (ENOENT). The cloud sandbox drops the host-path env, so the
          // override only applies when the sandbox actually exported the config home.
          const configDir = agentEnv[CONFIG_ENV];
          return provider(rule.model, {
            env: agentEnv,
            captureSessions: true,
            ...(configDir ? { sessionStorage: { sandboxProjectsDir: join(configDir, "projects") } } : {}),
          });
        },
        dispose: async () => home?.dispose(),
      };
    },
  };
}

export const claude: HarnessModule = {
  name: "claude",
  envKeys: CLAUDE_ENV_KEYS,
  fromEnv: () => createClaudeHarness(),
};
