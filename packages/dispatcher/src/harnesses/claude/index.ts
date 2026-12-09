import { join } from "node:path";
import { claudeCode } from "@ai-hero/sandcastle";
import { accessSecrets, type ModelAccess, resolveAccess } from "../../model-access.ts";
import type { Harness, HarnessModule } from "../harness.ts";
import { copyPoolEntries, stageConfigHome } from "../staging.ts";
import { claudeAccessEnv } from "./access.ts";
import { parseClaudeLine } from "./stream.ts";

const CONFIG_ENV = "CLAUDE_CONFIG_DIR";

/** What Claude Code maps its opus/sonnet/haiku shorthands to: harness tuning, not model access. */
const MODEL_ALIAS_KEYS = ["ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL"] as const;

export type ClaudeSettings = { modelAliases: Record<string, string> };

export function claudeSettingsFromEnv(env: NodeJS.ProcessEnv): ClaudeSettings {
  return { modelAliases: Object.fromEntries(MODEL_ALIAS_KEYS.flatMap((key) => (env[key] ? [[key, env[key]]] : []))) };
}

export type ClaudeHarnessOptions = {
  access: ModelAccess;
  settings?: ClaudeSettings;
  /** Sandcastle provider factory, injectable so tests can observe its options. */
  provider?: typeof claudeCode;
};

/** Claude Code on Sandcastle. */
export function createClaudeHarness({ access, settings = { modelAliases: {} }, provider = claudeCode }: ClaudeHarnessOptions): Harness {
  return {
    name: "claude",
    sandboxes: ["local", "cloud"],
    async prepare({ rule, skills, transcriptDir }) {
      const resolved = await resolveAccess(access);
      const reach = claudeAccessEnv(resolved);
      // Without skills there is nothing to stage: Claude keeps its default home inside the sandbox.
      const home =
        skills.names.length > 0
          ? await stageConfigHome((root) => copyPoolEntries(skills.pool, skills.names, join(root, ".claude", "skills"), "skill"))
          : undefined;
      const env: Record<string, string> = home ? { [CONFIG_ENV]: join(home.root, ".claude") } : {};
      return {
        mounts: home ? [{ hostPath: home.root, sandboxPath: home.root }] : [],
        env,
        secrets: accessSecrets(resolved),
        agent(sandboxEnv) {
          // The gateway was chosen at startup: its env wins over anything the sandbox brings.
          const agentEnv = { ...sandboxEnv, ...settings.modelAliases, ...reach };
          // A redirected config home moves the transcripts with it: point the capture there, or Sandcastle
          // fails to find the session file (ENOENT). The cloud sandbox drops the host-path env, so the
          // override only applies when the sandbox actually exported the config home.
          const configDir = agentEnv[CONFIG_ENV];
          const sessionStorage = {
            ...(configDir ? { sandboxProjectsDir: join(configDir, "projects") } : {}),
            ...(transcriptDir ? { hostProjectsDir: transcriptDir } : {}),
          };
          return provider(rule.model, {
            env: agentEnv,
            captureSessions: true,
            ...(Object.keys(sessionStorage).length > 0 ? { sessionStorage } : {}),
          });
        },
        dispose: async () => home?.dispose(),
      };
    },
    parseRawLine: parseClaudeLine,
  };
}

export const claude: HarnessModule = {
  name: "claude",
  fromEnv: (env, access) => createClaudeHarness({ access, settings: claudeSettingsFromEnv(env) }),
};
