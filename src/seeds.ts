import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The pi config seeds that wire the vendored litellm provider, mirroring the docker sandbox spec. */
export type LiteLLMSeedInput = {
  baseUrl: string;
  /** Authorization bearer for the IAP layer, refreshed per run on the host (the sandbox has no gcloud). */
  apiKey?: string;
  /** Extra headers, e.g. { "x-litellm-api-key": "<virtual key>" }. */
  headers?: Record<string, string>;
};

export type SeedFiles = Record<string, string>;

/** models.json registers the provider; settings.json pins it so pi never auto-picks a mis-routed model. */
export function litellmSeedFiles(seed: LiteLLMSeedInput, model: string): SeedFiles {
  const provider: Record<string, unknown> = {
    baseUrl: seed.baseUrl,
    api: "openai-completions",
    skills: { enabled: false },
    mcp: { enabled: false },
  };
  if (seed.apiKey) provider.apiKey = seed.apiKey;
  if (seed.headers && Object.keys(seed.headers).length > 0) provider.headers = seed.headers;
  return {
    "models.json": `${JSON.stringify({ providers: { litellm: provider } }, null, 2)}\n`,
    "settings.json": `${JSON.stringify({ defaultProvider: "litellm", defaultModel: model }, null, 2)}\n`,
  };
}

export async function writeSeeds(dir: string, files: SeedFiles): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content);
  }
}
