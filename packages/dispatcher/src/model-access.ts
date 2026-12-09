import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

/**
 * How the agent reaches a model, independent of the harness that runs it. Each harness translates this
 * value into its own format (env, config files); nothing from the host env is forwarded as-is.
 */
export type ModelAccess =
  | { gateway: "anthropic"; credential: { apiKey: string } | { oauthToken: string } }
  | { gateway: "openrouter"; apiKey: string }
  /** LiteLLM proxy, optionally behind an IAP whose short-lived bearer a host command prints. */
  | { gateway: "litellm"; baseUrl: string; virtualKey?: string; bearerHelper?: string };

/** What one run sees: the access with the fresh host bearer already fetched. */
export type ResolvedAccess =
  | Exclude<ModelAccess, { gateway: "litellm" }>
  | { gateway: "litellm"; baseUrl: string; virtualKey?: string; bearer?: string };

export type Gateway = ModelAccess["gateway"];

const gatewaySchema = z.enum(["anthropic", "openrouter", "litellm"], {
  error: (issue) => ({
    message:
      issue.input === undefined
        ? "MODEL_GATEWAY is required: anthropic | openrouter | litellm (see .env.example)"
        : `MODEL_GATEWAY must be one of anthropic | openrouter | litellm, got "${String(issue.input)}"`,
  }),
});

/**
 * Variables only this project ever read, which an older .env may still set; each now has a replacement.
 * Names other tools also read (LITELLM_HEADERS for pi-provider-litellm, ANTHROPIC_* for Claude Code) stay
 * out: the host shell may export them for its own agents, and nothing forwards them anymore.
 */
const REPLACED: Record<string, string> = {
  ANTHROPIC_AUTH_TOKEN_HELPER: "LITELLM_BEARER_HELPER (with MODEL_GATEWAY=litellm)",
};

export function modelAccessFromEnv(env: NodeJS.ProcessEnv): ModelAccess {
  const obsolete = Object.keys(REPLACED).filter((name) => env[name] !== undefined);
  if (obsolete.length > 0) {
    throw new Error(obsolete.map((name) => `${name} is no longer read, use ${REPLACED[name]}`).join("; "));
  }
  const parsed = gatewaySchema.safeParse(env.MODEL_GATEWAY || undefined);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "invalid MODEL_GATEWAY");
  const gateway = parsed.data;
  switch (gateway) {
    case "anthropic": {
      const apiKey = env.ANTHROPIC_API_KEY || undefined;
      const oauthToken = env.CLAUDE_CODE_OAUTH_TOKEN || undefined;
      if (Boolean(apiKey) === Boolean(oauthToken)) {
        throw new Error("MODEL_GATEWAY=anthropic needs exactly one of ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN");
      }
      return { gateway, credential: apiKey ? { apiKey } : { oauthToken: oauthToken as string } };
    }
    case "openrouter":
      return { gateway, apiKey: required(env, gateway, "OPENROUTER_API_KEY") };
    case "litellm": {
      const baseUrl = required(env, gateway, "LITELLM_BASE_URL");
      const virtualKey = env.LITELLM_API_KEY || undefined;
      const bearerHelper = env.LITELLM_BEARER_HELPER || undefined;
      if (!virtualKey && !bearerHelper) {
        throw new Error("MODEL_GATEWAY=litellm needs LITELLM_API_KEY, LITELLM_BEARER_HELPER, or both");
      }
      return { gateway, baseUrl, virtualKey, bearerHelper };
    }
  }
}

function required(env: NodeJS.ProcessEnv, gateway: Gateway, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`MODEL_GATEWAY=${gateway} needs ${name}`);
  return value;
}

const execFileAsync = promisify(execFile);

/**
 * Fetches the per-run credential. The bearer helper runs on the host, which has the toolchain and
 * rights the sandbox lacks (gcloud for an IAP), and only its output reaches the run.
 */
export async function resolveAccess(access: ModelAccess): Promise<ResolvedAccess> {
  if (access.gateway !== "litellm") return access;
  const { bearerHelper, ...rest } = access;
  if (!bearerHelper) return rest;
  const { stdout } = await execFileAsync("/bin/sh", ["-c", bearerHelper]);
  return { ...rest, bearer: stdout.trim() || undefined };
}

/** The credential values an access carries: what must never reach the records. */
export function accessSecrets(access: ModelAccess | ResolvedAccess): string[] {
  switch (access.gateway) {
    case "anthropic":
      return ["apiKey" in access.credential ? access.credential.apiKey : access.credential.oauthToken];
    case "openrouter":
      return [access.apiKey];
    case "litellm":
      return [access.virtualKey, "bearer" in access ? access.bearer : undefined].filter((value) => value !== undefined);
  }
}

/**
 * How a LiteLLM proxy is authenticated. LiteLLM reads the virtual key from `Authorization: Bearer` by
 * default; an IAP in front of it claims that header for its own bearer, so the key moves to
 * `x-litellm-api-key`, which the proxy also accepts.
 */
export function litellmAuth(access: Extract<ResolvedAccess, { gateway: "litellm" }>): {
  authorization?: string;
  headers: Record<string, string>;
} {
  if (access.bearer) {
    return {
      authorization: access.bearer,
      headers: access.virtualKey ? { "x-litellm-api-key": `Bearer ${access.virtualKey}` } : {},
    };
  }
  return { authorization: access.virtualKey, headers: {} };
}
