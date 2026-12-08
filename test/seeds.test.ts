import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { litellmSeedFiles, writeSeeds } from "../src/seeds.ts";

const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("litellmSeedFiles", () => {
  it("registers the litellm provider in models.json with the fresh bearer and headers", () => {
    const files = litellmSeedFiles(
      { baseUrl: "https://litellm.example", apiKey: "iap-bearer", headers: { "x-litellm-api-key": "vkey" } },
      "deepseek.deepseek-v4-flash",
    );

    const models = JSON.parse(files["models.json"]!) as { providers: { litellm: Record<string, unknown> } };
    expect(models.providers.litellm).toMatchObject({
      baseUrl: "https://litellm.example",
      api: "openai-completions",
      apiKey: "iap-bearer",
      headers: { "x-litellm-api-key": "vkey" },
      skills: { enabled: false },
      mcp: { enabled: false },
    });
    expect(JSON.parse(files["settings.json"]!)).toEqual({
      defaultProvider: "litellm",
      defaultModel: "deepseek.deepseek-v4-flash",
    });
  });

  it("omits the apiKey when no bearer is available and keeps headers", () => {
    const files = litellmSeedFiles({ baseUrl: "https://litellm.example", headers: { "x-litellm-api-key": "vkey" } }, "m");

    const models = JSON.parse(files["models.json"]!) as { providers: { litellm: Record<string, unknown> } };
    expect(models.providers.litellm.apiKey).toBeUndefined();
    expect(models.providers.litellm.headers).toEqual({ "x-litellm-api-key": "vkey" });
  });

  it("writes the seed files under a directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "seed-test-"));
    scratch.push(dir);

    await writeSeeds(dir, litellmSeedFiles({ baseUrl: "https://litellm.example" }, "m"));

    expect(await readFile(join(dir, "models.json"), "utf8")).toContain('"providers"');
    expect(await readFile(join(dir, "settings.json"), "utf8")).toContain('"defaultProvider": "litellm"');
  });
});
