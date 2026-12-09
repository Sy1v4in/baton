# Model access is explicit and harness-neutral

The gateway an agent reaches its model through is a named value: `MODEL_GATEWAY` (`anthropic` | `openrouter` | `litellm`) plus that gateway's own variables, parsed once into a `ModelAccess` (`packages/dispatcher/src/model-access.ts`). Each harness translates it into its own format with an exhaustive switch (`packages/dispatcher/src/harnesses/<name>/access.ts`): Claude Code env for claude, built-in provider env or the litellm extension's `models.json`/`settings.json` for pi. Adding a gateway does not compile until every harness handles it; a combination a harness cannot serve (pi with a Claude subscription token) fails startup.

This replaces forwarding the host's model env as-is. Model access used to be written in Claude Code's dialect (`ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`, `ANTHROPIC_AUTH_TOKEN_HELPER`), pi inferred LiteLLM from any base URL and re-parsed Claude's header format, and the gateway was never named. Forwarding raw env also required per-harness `envKeys` and a cross-harness leak check; with nothing forwarded, neither is needed, and the host shell's own Claude Code variables never reach a sandbox.

The LiteLLM IAP rule lives with the gateway, not the harness: behind an IAP the bearer takes `Authorization` and the virtual key moves to `x-litellm-api-key`; without one the key is the bearer, LiteLLM's default.

Rejected: putting the translation on the gateway side. `ANTHROPIC_*` and `models.json` are harness knowledge; a gateway is a URL and credentials.

Trade-off accepted: a breaking `.env` change. `ANTHROPIC_AUTH_TOKEN_HELPER`, which only this project read, fails startup with its replacement named. Arbitrary headers (`LITELLM_HEADERS`) are dropped until a need appears, but the variable is not blocked: pi-provider-litellm reads the same name, so the host shell may export it for the operator's own pi. The same holds for the generic `ANTHROPIC_*`.

This refines ADR 0003, which had pi parse `LITELLM_*` itself.
