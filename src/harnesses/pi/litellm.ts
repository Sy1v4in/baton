/**
 * pi has no built-in LiteLLM gateway support: the vendored pi-provider-litellm extension reads its
 * provider from the config home (models.json/settings.json), never from env. The host materialises those
 * files from LITELLM_* (falling back on the Claude-style gateway vars) plus the per-run bearer.
 */

/** Host-side only: written into the staged config home, never forwarded as env. */
export type LiteLLMConfig = {
  baseUrl: string;
  /** The virtual key sent as the x-litellm-api-key header. */
  apiKey?: string;
  headers?: Record<string, string>;
};

export function litellmConfigFromEnv(env: NodeJS.ProcessEnv): LiteLLMConfig | undefined {
  const baseUrl = env.LITELLM_BASE_URL ?? env.ANTHROPIC_BASE_URL;
  if (!baseUrl) return undefined;
  // The gateway header chain: explicit JSON, else the Claude-style header (x-litellm-api-key: Bearer …),
  // else a bare virtual key. The seeds reuse whatever the claude path forwards today.
  const headers =
    (env.LITELLM_HEADERS ? parseJsonHeaders(env.LITELLM_HEADERS) : undefined) ??
    (env.ANTHROPIC_CUSTOM_HEADERS ? parseCustomHeaders(env.ANTHROPIC_CUSTOM_HEADERS) : undefined) ??
    (env.LITELLM_API_KEY ? { "x-litellm-api-key": env.LITELLM_API_KEY } : undefined);
  const apiKey = env.LITELLM_API_KEY ?? Object.values(headers ?? {})[0];
  return { baseUrl, apiKey, headers };
}

/** models.json registers the provider; settings.json pins it so pi never auto-picks a mis-routed model. */
export function litellmSeedFiles(litellm: LiteLLMConfig, model: string, bearer: string | undefined): Record<string, string> {
  const provider: Record<string, unknown> = {
    baseUrl: litellm.baseUrl,
    api: "openai-completions",
    skills: { enabled: false },
    mcp: { enabled: false },
  };
  // The IAP bearer authorises the gateway layer; the sandbox has no gcloud to fetch one itself.
  if (bearer) provider.apiKey = bearer;
  if (litellm.headers && Object.keys(litellm.headers).length > 0) provider.headers = litellm.headers;
  return {
    "models.json": `${JSON.stringify({ providers: { litellm: provider } }, null, 2)}\n`,
    "settings.json": `${JSON.stringify({ defaultProvider: "litellm", defaultModel: model }, null, 2)}\n`,
  };
}

function parseJsonHeaders(raw: string): Record<string, string> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") return parsed as Record<string, string>;
  } catch {
    return undefined;
  }
  return undefined;
}

/** Claude Code's custom headers: space-separated `Name: value` pairs, values may contain spaces. */
function parseCustomHeaders(raw: string): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  const pair = /([A-Za-z0-9-]+)\s*:\s*([^:]*?)(?=\s+[A-Za-z0-9-]+\s*:|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pair.exec(raw)) !== null) {
    const value = match[2]!.trim();
    if (value) headers[match[1]!] = value;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}
