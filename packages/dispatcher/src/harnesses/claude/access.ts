import { litellmAuth, type ResolvedAccess } from "../../model-access.ts";

/** OpenRouter's Anthropic-compatible endpoint; Claude Code appends /v1/messages itself. */
const OPENROUTER_BASE_URL = "https://openrouter.ai/api";

/**
 * The env Claude Code needs to reach the model. Claude Code sends ANTHROPIC_AUTH_TOKEN as
 * `Authorization: Bearer` and ANTHROPIC_API_KEY as `x-api-key`; without one of them it has no credential.
 */
export function claudeAccessEnv(access: ResolvedAccess): Record<string, string> {
  switch (access.gateway) {
    case "anthropic":
      return "apiKey" in access.credential
        ? { ANTHROPIC_API_KEY: access.credential.apiKey }
        : { CLAUDE_CODE_OAUTH_TOKEN: access.credential.oauthToken };
    case "openrouter":
      // OpenRouter reads a bearer; an Anthropic key left in x-api-key would bypass it.
      return { ANTHROPIC_BASE_URL: OPENROUTER_BASE_URL, ANTHROPIC_AUTH_TOKEN: access.apiKey, ANTHROPIC_API_KEY: "" };
    case "litellm": {
      const { authorization, headers } = litellmAuth(access);
      const custom = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
      return {
        ANTHROPIC_BASE_URL: access.baseUrl,
        ...(authorization ? { ANTHROPIC_AUTH_TOKEN: authorization } : {}),
        ...(custom.length > 0 ? { ANTHROPIC_CUSTOM_HEADERS: custom.join("\n") } : {}),
      };
    }
    default:
      return unreachable(access);
  }
}

function unreachable(access: never): never {
  throw new Error(`unsupported gateway ${JSON.stringify(access)}`);
}
