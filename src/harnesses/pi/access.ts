import { litellmAuth, type ModelAccess, type ResolvedAccess } from "../../model-access.ts";

/** How pi reaches the model for one run: env for its built-in providers, config files for the litellm extension. */
export type PiAccess = {
  env: Record<string, string>;
  /** Files written into pi's config home. */
  files: Record<string, string>;
  /** The model as pi's --model must read it. */
  model: string;
};

/** pi has no use for a Claude subscription token; refusing it at startup beats failing the first card. */
export function assertPiReaches(access: ModelAccess): void {
  if (access.gateway === "anthropic" && "oauthToken" in access.credential) throw subscriptionRefused();
}

const subscriptionRefused = () =>
  new Error("pi cannot use CLAUDE_CODE_OAUTH_TOKEN: set ANTHROPIC_API_KEY or use another gateway");

export function piAccess(access: ResolvedAccess, model: string): PiAccess {
  switch (access.gateway) {
    case "anthropic":
      if (!("apiKey" in access.credential)) throw subscriptionRefused();
      return { env: { ANTHROPIC_API_KEY: access.credential.apiKey }, files: {}, model: qualified("anthropic", model) };
    case "openrouter":
      return { env: { OPENROUTER_API_KEY: access.apiKey }, files: {}, model: qualified("openrouter", model) };
    case "litellm":
      return { env: {}, files: litellmSeedFiles(access, model), model };
    default:
      return unreachable(access);
  }
}

/**
 * pi resolves --model by fuzzy match across every provider with credentials; `provider/id` pins the one
 * the gateway names. A model already qualified for that provider is left alone.
 */
function qualified(provider: string, model: string): string {
  return model.startsWith(`${provider}/`) ? model : `${provider}/${model}`;
}

/**
 * The vendored pi-provider-litellm extension reads its provider from the config home, not env.
 * models.json registers it; settings.json pins it so pi never auto-picks a mis-routed model.
 */
function litellmSeedFiles(access: Extract<ResolvedAccess, { gateway: "litellm" }>, model: string): Record<string, string> {
  const { authorization, headers } = litellmAuth(access);
  const provider: Record<string, unknown> = {
    baseUrl: access.baseUrl,
    api: "openai-completions",
    skills: { enabled: false },
    mcp: { enabled: false },
  };
  if (authorization) provider.apiKey = authorization;
  if (Object.keys(headers).length > 0) provider.headers = headers;
  return {
    "models.json": `${JSON.stringify({ providers: { litellm: provider } }, null, 2)}\n`,
    "settings.json": `${JSON.stringify({ defaultProvider: "litellm", defaultModel: model }, null, 2)}\n`,
  };
}

function unreachable(access: never): never {
  throw new Error(`unsupported gateway ${JSON.stringify(access)}`);
}
