import { join } from "node:path";
import { accessSecrets, type ModelAccess, resolveAccess } from "../../model-access.ts";
import type { Harness, HarnessModule, SessionStore } from "../harness.ts";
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
};

/** Claude Code's launch: no option beyond what every harness resolves. */
export type ClaudeLaunch = { harness: "claude"; model: string; env: Record<string, string>; sessions: SessionStore };

/** Claude Code, with the role's skills in a redirected config home when the sandbox mounts it. */
export function createClaudeHarness({ access, settings = { modelAliases: {} } }: ClaudeHarnessOptions): Harness {
  return {
    name: "claude",
    sandboxes: ["local", "cloud"],
    async prepare({ rule, skills, transcriptDir, hostStaging }) {
      const resolved = await resolveAccess(access);
      // Without skills, or in a sandbox that mounts nothing of the host, Claude keeps its default home inside the sandbox.
      const home =
        hostStaging && skills.names.length > 0
          ? await stageConfigHome((root) => copyPoolEntries(skills.pool, skills.names, join(root, ".claude", "skills"), "skill"))
          : undefined;
      const configDir = home ? join(home.root, ".claude") : undefined;
      const env: Record<string, string> = configDir ? { [CONFIG_ENV]: configDir } : {};
      return {
        mounts: home ? [{ hostPath: home.root, sandboxPath: home.root }] : [],
        env,
        secrets: accessSecrets(resolved),
        launch: {
          harness: "claude",
          model: rule.model,
          env: { ...settings.modelAliases, ...claudeAccessEnv(resolved) },
          // A redirected config home moves the transcripts with it: the session store must look there.
          sessions: {
            ...(configDir ? { sandboxDir: join(configDir, "projects") } : {}),
            ...(transcriptDir ? { hostDir: transcriptDir } : {}),
          },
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
