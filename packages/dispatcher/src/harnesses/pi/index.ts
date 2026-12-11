import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { accessSecrets, type ModelAccess, resolveAccess } from "../../model-access.ts";
import type { Harness, HarnessModule, SessionStore } from "../harness.ts";
import { copyPoolEntries, stageConfigHome, writeFiles } from "../staging.ts";
import { assertPiReaches, piAccess } from "./access.ts";
import { checkoutContextMounts } from "./context-files.ts";
import { parsePiLine } from "./stream.ts";

export const thinkingSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh"], {
  error: (issue) => ({ message: `AGENT_THINKING must be one of off|minimal|low|medium|high|xhigh, got "${String(issue.input)}"` }),
});

export type PiSettings = {
  /** Passed to pi's --thinking; "off" by default since pi's own default is rejected by some models. */
  thinking: z.infer<typeof thinkingSchema>;
};

export function piSettingsFromEnv(env: NodeJS.ProcessEnv): PiSettings {
  const thinking = thinkingSchema.safeParse(env.AGENT_THINKING ?? "off");
  if (!thinking.success) throw new Error(thinking.error.issues[0]?.message ?? "invalid AGENT_THINKING");
  return { thinking: thinking.data };
}

/** pi has no built-in gateway provider nor subagents: both ship as vendored extensions. */
const EXTENSIONS = ["pi-provider-litellm", "pi-subagents"] as const;
const defaultExtensionsPool = (): string => fileURLToPath(new URL("../../../extensions/pool/", import.meta.url));

const CONFIG_ENV = "PI_CODING_AGENT_DIR";

export type PiHarnessOptions = {
  access: ModelAccess;
  settings?: PiSettings;
  /** Root of the vendored extension packages. Resolved relative to the package by default. */
  extensionsPool?: string;
};

/** pi's launch: its thinking level on top of what every harness resolves. */
export type PiLaunch = { harness: "pi"; model: string; env: Record<string, string>; sessions: SessionStore; thinking: PiSettings["thinking"] };

/**
 * pi. Its config home always exists (extensions must be staged) and holds the skills, the extensions (pi
 * auto-loads <agentDir>/extensions/), the gateway's config files and the session transcripts. It only runs where
 * the sandbox mounts that home (its `sandboxes`), so it always stages it.
 */
export function createPiHarness({ access, settings = { thinking: "off" }, extensionsPool = defaultExtensionsPool() }: PiHarnessOptions): Harness {
  return {
    name: "pi",
    // The cloud template ships Claude Code only.
    sandboxes: ["local"],
    async prepare({ rule, skills, checkout, transcriptDir }) {
      const resolved = await resolveAccess(access);
      const contextMounts = await checkoutContextMounts(checkout);
      const reach = piAccess(resolved, rule.model);
      const home = await stageConfigHome(async (root) => {
        await copyPoolEntries(skills.pool, skills.names, join(root, "skills"), "skill");
        await copyPoolEntries(extensionsPool, EXTENSIONS, join(root, "extensions"), "extension");
        await writeFiles(root, reach.files);
      });
      return {
        mounts: [{ hostPath: home.root, sandboxPath: home.root }, ...contextMounts],
        env: { [CONFIG_ENV]: home.root },
        secrets: accessSecrets(resolved),
        launch: {
          harness: "pi",
          model: reach.model,
          env: reach.env,
          thinking: settings.thinking,
          // pi writes its sessions under <agentDir>/sessions.
          sessions: { sandboxDir: join(home.root, "sessions"), ...(transcriptDir ? { hostDir: transcriptDir } : {}) },
        },
        dispose: () => home.dispose(),
      };
    },
    parseRawLine: parsePiLine,
  };
}

export const pi: HarnessModule = {
  name: "pi",
  fromEnv: (env, access) => {
    assertPiReaches(access);
    return createPiHarness({ access, settings: piSettingsFromEnv(env) });
  },
};
