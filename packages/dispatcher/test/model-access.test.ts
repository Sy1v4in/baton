import { describe, expect, it } from "vitest";
import { litellmAuth, modelAccessFromEnv, resolveAccess } from "../src/model-access.ts";

describe("modelAccessFromEnv", () => {
  it("requires a gateway and names the accepted ones", () => {
    expect(() => modelAccessFromEnv({})).toThrow("MODEL_GATEWAY is required: anthropic | openrouter | litellm");
    expect(() => modelAccessFromEnv({ MODEL_GATEWAY: "bedrock" })).toThrow(
      'MODEL_GATEWAY must be one of anthropic | openrouter | litellm, got "bedrock"',
    );
  });

  it("reads an Anthropic API key or a Claude subscription token, exactly one", () => {
    expect(modelAccessFromEnv({ MODEL_GATEWAY: "anthropic", ANTHROPIC_API_KEY: "sk-ant" })).toEqual({
      gateway: "anthropic",
      credential: { apiKey: "sk-ant" },
    });
    expect(modelAccessFromEnv({ MODEL_GATEWAY: "anthropic", CLAUDE_CODE_OAUTH_TOKEN: "oat" })).toEqual({
      gateway: "anthropic",
      credential: { oauthToken: "oat" },
    });
    const exactlyOne = "MODEL_GATEWAY=anthropic needs exactly one of ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN";
    expect(() => modelAccessFromEnv({ MODEL_GATEWAY: "anthropic" })).toThrow(exactlyOne);
    expect(() =>
      modelAccessFromEnv({ MODEL_GATEWAY: "anthropic", ANTHROPIC_API_KEY: "sk-ant", CLAUDE_CODE_OAUTH_TOKEN: "oat" }),
    ).toThrow(exactlyOne);
  });

  it("reads an OpenRouter key and names it when missing", () => {
    expect(modelAccessFromEnv({ MODEL_GATEWAY: "openrouter", OPENROUTER_API_KEY: "sk-or" })).toEqual({
      gateway: "openrouter",
      apiKey: "sk-or",
    });
    expect(() => modelAccessFromEnv({ MODEL_GATEWAY: "openrouter" })).toThrow("MODEL_GATEWAY=openrouter needs OPENROUTER_API_KEY");
  });

  it("reads a LiteLLM proxy with its virtual key and IAP bearer helper", () => {
    expect(
      modelAccessFromEnv({
        MODEL_GATEWAY: "litellm",
        LITELLM_BASE_URL: "https://litellm.example",
        LITELLM_API_KEY: "sk-litellm",
        LITELLM_BEARER_HELPER: "gcloud auth print-identity-token",
      }),
    ).toEqual({
      gateway: "litellm",
      baseUrl: "https://litellm.example",
      virtualKey: "sk-litellm",
      bearerHelper: "gcloud auth print-identity-token",
    });
  });

  it("refuses a LiteLLM proxy without a base URL or without any credential", () => {
    expect(() => modelAccessFromEnv({ MODEL_GATEWAY: "litellm", LITELLM_API_KEY: "k" })).toThrow(
      "MODEL_GATEWAY=litellm needs LITELLM_BASE_URL",
    );
    expect(() => modelAccessFromEnv({ MODEL_GATEWAY: "litellm", LITELLM_BASE_URL: "https://litellm.example" })).toThrow(
      "MODEL_GATEWAY=litellm needs LITELLM_API_KEY, LITELLM_BEARER_HELPER, or both",
    );
  });

  it("names the replacement of this project's obsolete variables", () => {
    expect(() => modelAccessFromEnv({ MODEL_GATEWAY: "litellm", ANTHROPIC_AUTH_TOKEN_HELPER: "gcloud" })).toThrow(
      "ANTHROPIC_AUTH_TOKEN_HELPER is no longer read, use LITELLM_BEARER_HELPER",
    );
  });

  it("ignores LITELLM_HEADERS: the host shell may export it for its own pi", () => {
    expect(
      modelAccessFromEnv({ MODEL_GATEWAY: "litellm", LITELLM_BASE_URL: "https://litellm.example", LITELLM_API_KEY: "sk-1", LITELLM_HEADERS: "{}" }),
    ).toEqual({ gateway: "litellm", baseUrl: "https://litellm.example", virtualKey: "sk-1" });
  });

  it("ignores the host's own Claude Code variables: nothing forwards them anymore", () => {
    expect(
      modelAccessFromEnv({ MODEL_GATEWAY: "openrouter", OPENROUTER_API_KEY: "sk-or", ANTHROPIC_BASE_URL: "https://elsewhere" }),
    ).toEqual({ gateway: "openrouter", apiKey: "sk-or" });
  });
});

describe("resolveAccess", () => {
  const litellm = { gateway: "litellm" as const, baseUrl: "https://litellm.example", virtualKey: "k" };

  it("runs the bearer helper on the host and keeps its trimmed output", async () => {
    expect(await resolveAccess({ ...litellm, bearerHelper: "printf '  a+bearer\\n'" })).toEqual({ ...litellm, bearer: "a+bearer" });
  });

  it("leaves no bearer when the helper prints nothing or there is none", async () => {
    expect(await resolveAccess({ ...litellm, bearerHelper: "printf ''" })).toEqual({ ...litellm, bearer: undefined });
    expect(await resolveAccess(litellm)).toEqual(litellm);
  });

  it("passes other gateways through", async () => {
    const openrouter = { gateway: "openrouter" as const, apiKey: "sk-or" };
    expect(await resolveAccess(openrouter)).toEqual(openrouter);
  });
});

describe("litellmAuth", () => {
  const base = { gateway: "litellm" as const, baseUrl: "https://litellm.example" };

  it("gives Authorization to the IAP bearer and moves the virtual key to x-litellm-api-key", () => {
    expect(litellmAuth({ ...base, virtualKey: "sk-litellm", bearer: "iap" })).toEqual({
      authorization: "iap",
      headers: { "x-litellm-api-key": "Bearer sk-litellm" },
    });
  });

  it("sends the virtual key as the bearer without an IAP", () => {
    expect(litellmAuth({ ...base, virtualKey: "sk-litellm" })).toEqual({ authorization: "sk-litellm", headers: {} });
  });
});
