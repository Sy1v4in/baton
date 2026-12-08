import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pi as piProvider } from "@ai-hero/sandcastle";
import { z } from "zod";
import type { Harness, HarnessModule } from "../harness.ts";
import { copyPoolEntries, stageConfigHome, writeFiles } from "../staging.ts";
import { type LiteLLMConfig, litellmConfigFromEnv, litellmSeedFiles } from "./litellm.ts";

/**
 * pi reads provider credentials from env vars per provider: the anthropic-compatible set (without
 * Claude's macros) plus OpenRouter, whose key is the env-only credential available here. Note the
 * leak check: a key wired here but absent from the selected harness fails startup, by design.
 */
export const PI_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "OPENROUTER_API_KEY",
] as const;

export const thinkingSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh"], {
  error: (issue) => ({ message: `AGENT_THINKING must be one of off|minimal|low|medium|high|xhigh, got "${String(issue.input)}"` }),
});

export type PiSettings = {
  /** Passed to the provider's --thinking; "off" by default since pi's own default is rejected by some models. */
  thinking: z.infer<typeof thinkingSchema>;
  /** Gateway wiring for the vendored litellm provider; without it no seeds are written. */
  litellm?: LiteLLMConfig;
};

export function piSettingsFromEnv(env: NodeJS.ProcessEnv): PiSettings {
  const thinking = thinkingSchema.safeParse(env.AGENT_THINKING ?? "off");
  if (!thinking.success) throw new Error(thinking.error.issues[0]?.message ?? "invalid AGENT_THINKING");
  return { thinking: thinking.data, litellm: litellmConfigFromEnv(env) };
}

/** pi has no built-in gateway provider nor subagents: both ship as vendored extensions. */
const EXTENSIONS = ["pi-provider-litellm", "pi-subagents"] as const;
const defaultExtensionsPool = (): string => fileURLToPath(new URL("../../../extensions/pool/", import.meta.url));

const CONFIG_ENV = "PI_CODING_AGENT_DIR";

export type PiHarnessOptions = {
  /** Sandcastle provider factory, injectable so tests can observe its options. */
  provider?: typeof piProvider;
  /** Root of the vendored extension packages. Resolved relative to the package by default. */
  extensionsPool?: string;
};

/**
 * pi on Sandcastle. Its config home always exists (extensions must be staged) and holds the skills, the
 * extensions (pi auto-loads <agentDir>/extensions/), the litellm seeds and the session transcripts.
 */
export function createPiHarness(settings: PiSettings, options: PiHarnessOptions = {}): Harness {
  const provider = options.provider ?? piProvider;
  const extensionsPool = options.extensionsPool ?? defaultExtensionsPool();
  return {
    name: "pi",
    // The cloud template ships Claude Code only.
    sandboxes: ["local"],
    async prepare({ rule, skills, bearer }) {
      const home = await stageConfigHome(async (root) => {
        await copyPoolEntries(skills.pool, skills.names, join(root, "skills"), "skill");
        await copyPoolEntries(extensionsPool, EXTENSIONS, join(root, "extensions"), "extension");
        if (settings.litellm) await writeFiles(root, litellmSeedFiles(settings.litellm, rule.model, bearer));
      });
      return {
        mounts: [{ hostPath: home.root, sandboxPath: home.root }],
        env: { [CONFIG_ENV]: home.root },
        agent(env) {
          const agentEnv = bearer ? { ...env, ANTHROPIC_AUTH_TOKEN: bearer } : env;
          // pi writes sessions under <agentDir>/sessions; point the capture there when the home was exported.
          const configDir = agentEnv[CONFIG_ENV];
          return provider(rule.model, {
            env: agentEnv,
            captureSessions: true,
            thinking: settings.thinking,
            ...(configDir ? { sessionStorage: { sandboxSessionsDir: join(configDir, "sessions") } } : {}),
          });
        },
        dispose: () => home.dispose(),
      };
    },
  };
}

export const pi: HarnessModule = {
  name: "pi",
  envKeys: PI_ENV_KEYS,
  fromEnv: (env) => createPiHarness(piSettingsFromEnv(env)),
};
