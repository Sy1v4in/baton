# Harnesses and model access

Two independent choices: the **harness** is the agent program that runs in the sandbox, the **gateway** is how that program reaches its model.

## Harness

`AGENT_HARNESS` picks the agent harness (default `claude`); a rule can override it with its `Rule.harness` field.

| Harness | Notes |
|---|---|
| `claude` | Claude Code. The only harness supported in the cloud sandbox. |
| `pi` | the same `SKILL.md` skills; reasoning level via `AGENT_THINKING` |

Each harness is an adapter under `packages/dispatcher/src/harnesses/<name>/` that prepares its own run (config home, skills, session capture, its own settings); the runner only knows its interface (ADR 0003). A harness's settings are read only if a rule runs on it: an invalid `AGENT_THINKING` does not block a `claude` deployment.

`AGENT_MODEL` (default `sonnet`) is the model name as the gateway knows it. pi qualifies it with the provider for `anthropic` and `openrouter` (`anthropic/<model>`, `openrouter/<model>`). For Claude, `ANTHROPIC_DEFAULT_SONNET_MODEL` and its siblings set what the `opus`/`sonnet`/`haiku` shorthands map to.

```bash
npm start          # default harness (claude)
npm run start:pi   # AGENT_HARNESS=pi through an optional .env.pi layered over .env
```

## Model access

Model access does not depend on the harness: `MODEL_GATEWAY` (required) names the gateway, and its own variables describe it.

| `MODEL_GATEWAY` | Variables |
|---|---|
| `anthropic` | exactly one of `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` (claude only) |
| `openrouter` | `OPENROUTER_API_KEY` |
| `litellm` | `LITELLM_BASE_URL`, plus `LITELLM_API_KEY`, `LITELLM_BEARER_HELPER`, or both |

Each harness translates the gateway into its own format (`packages/dispatcher/src/harnesses/<name>/access.ts`). No other host variable enters the sandbox, and a combination a harness cannot serve (pi with a Claude subscription token) fails the startup (ADR 0004).

### LiteLLM behind an IAP

`LITELLM_BEARER_HELPER` runs on the host (which has gcloud and the permissions) before each run; its bearer takes `Authorization` and the virtual key is sent as `x-litellm-api-key`. Without an IAP, the virtual key is the bearer.

On the Claude Code side, a system `managed-settings.json` may enforce an `apiKeyHelper` through a path relative to `$HOME`: that script does not exist in the sandbox, but the credential the gateway provides is enough for Claude Code not to call it.

With `MODEL_GATEWAY=litellm`, pi also gets **config seeds** (`models.json`/`settings.json`) written on the host from `LITELLM_*` and the fresh per-run IAP bearer: pi reads its config dir, not the environment, for this provider.

### Migrating an older `.env` (LiteLLM + IAP)

| Before | After |
|---|---|
| — | `MODEL_GATEWAY=litellm` |
| `ANTHROPIC_BASE_URL` | `LITELLM_BASE_URL` |
| `ANTHROPIC_CUSTOM_HEADERS=x-litellm-api-key: Bearer <key>` | `LITELLM_API_KEY=<key>` (no "Bearer") |
| `ANTHROPIC_AUTH_TOKEN_HELPER` | `LITELLM_BEARER_HELPER` |

The former variables specific to this project fail the startup and name their replacement.

## Sandboxes

Agents run in a [Sandcastle](https://github.com/mattpocock/sandcastle) sandbox (ADR 0010):

- **local** (default): Seatbelt on macOS;
- **cloud**: E2B, for cards carrying `CLOUD_LABEL` (`agent:cloud`). `E2B_API_KEY` is read on the host by Sandcastle and never forwarded into the sandbox. Untested so far: see [Known limitations](known-limitations.md).

## pi extensions

The `pi` harness also ships its **vendored extensions** (`packages/dispatcher/extensions/pool/`) — the LiteLLM provider and sub-agents — placed in `<configDir>/extensions/`. The sub-agents' runtime dependencies are installed by `npm install`, through the workspace's `postinstall`. All this code lives in `packages/dispatcher/src/harnesses/pi/`; details in [`docs/specs/harness-seam.md`](../specs/harness-seam.md).
