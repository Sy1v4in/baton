# RFC: run a card with a configurable agent harness

Status: accepted (grilled with the user); the descriptor table is superseded by [ADR 0003](../adr/0003-harness-prepares-its-own-run.md)

## Problem Statement

The dispatcher can only hand a card to the Claude Code harness. Three places hardcode it:

1. **`src/runner.ts`** unconditionally builds `claudeCode(rule.model, { env })`; the local sandbox factory forces `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_TMPDIR`; and the session-capture fix we landed points Sandcastle at Claude's `sandboxProjectsDir`.
2. **`src/config.ts`** forwards a *global* list of model-access env vars (`AGENT_ENV_KEYS`, all `ANTHROPIC_*`/`CLAUDE_*`) regardless of which harness runs. Nothing stops a hypothetical `pi` run from receiving credentials meant for Claude, or a `codex` run from receiving Anthropic credentials.
3. **Config is parsed by hand** from `process.env`. There is no schema, so an invalid harness/env pairing is a runtime surprise, not something the type system or a parser rejects up front.

Separately, it is currently impossible to *choose* a harness at all: no `Rule` field, no env knob. Adding one requires a typed seam that makes the mapping explicit and forbids cross-harness leakage.

An adjacent assumption to revisit: skills are staged into `CLAUDE_CONFIG_DIR/.claude/skills` — a Claude-only target. Other harnesses read their skills from a different directory (pi → its config dir, codex → `~/.codex/skills`), so staging must be harness-aware.

## Solution

Introduce a **harness seam**: a small typed descriptor, one per supported harness, that owns everything harness-specific. The runner and the config layer become consumers of this table instead of inlining Claude specifics.

### Harness descriptor

> Superseded by [ADR 0003](../adr/0003-harness-prepares-its-own-run.md): each harness is now an adapter under `src/harnesses/<name>/` that prepares its own run; the runner no longer interprets a descriptor. The goals below (per-harness env keys, staging target, session capture) still hold.

```ts
// src/harnesses.ts — the seam
export type Harness = "claude" | "pi"; // "codex" later
export type HarnessStatus = "active" | "documented-limitation";

export type HarnessDescriptor = {
  /** Sandcastle provider factory, e.g. claudeCode | pi. */
  provider: (model: string, options: Record<string, unknown>) => unknown;
  /** Env keys forwarded to the sandbox for *this* harness only. Never a global list. */
  envKeys: readonly string[];
  /** Staging: dir the staged skills live in (relative to the config dir), and the env that makes
   *  the harness read them there (claude → CLAUDE_CONFIG_DIR, pi → PI_CODING_AGENT_DIR). */
  skills: { dir: (configDir: string) => string; configEnv: string | null };
  /** Session capture: where the harness writes its transcripts, and which Sandcastle
   *  session-storage field overrides it. claude stores per-project transcripts, pi per-session. */
  sessionStorage: {
    dir: (configDir: string) => string;
    field: "sandboxProjectsDir" | "sandboxSessionsDir";
  };
  /** Whether Sandcastle should capture sessions at all (always true; needed for retry resume). */
  captureSessions: boolean;
  /** Only claude parses usage back from the captured transcript; others leave usage to the stream. */
  parseUsage: boolean;
  status: HarnessStatus;
};

export const HARNESSES = {
  claude: { provider: claudeCode, envKeys: CLAUDE_ENV_KEYS, skills: { dir: (d) => `${d}/skills`, configEnv: "CLAUDE_CONFIG_DIR" }, sessionStorage: { dir: (d) => `${d}/projects`, field: "sandboxProjectsDir" }, captureSessions: true, parseUsage: true, status: "active" },
  pi:     { provider: pi,     envKeys: PI_ENV_KEYS,     skills: { dir: (d) => `${d}/skills`, configEnv: "PI_CODING_AGENT_DIR" }, sessionStorage: { dir: (d) => `${d}/sessions`, field: "sandboxSessionsDir" }, captureSessions: true, parseUsage: false, status: "active" },
} satisfies Record<Harness, HarnessDescriptor>;
```

`HARNESSES` is typed with `satisfies Record<Harness, …>`, so the compiler rejects a descriptor that, say, wires `envKeys` from another harness or uses a field the API does not provide. Because `envKeys` is a property of the descriptor (not a module-level list), the very shape cannot carry `ANTHROPIC_API_KEY` on the `pi` entry without an explicit choice.

### A `Rule` carries its harness

A rule gains a `harness: Harness` field. The top-level `AGENT_HARNESS` env sets the default every rule inherits; a rule may override it per role. `validateConfig` rejects a rule whose harness cannot be resolved (unknown name).

Model access is configured by `model` plus the harness's own env keys: `rule.model` is the model string passed to the provider, and the harness's `envKeys` are the only model-access vars forwarded to that sandbox.

### Typed config via zod

`src/config.ts` moves from hand-rolled `env` parsing to a **zod schema** (zod is already a dependency). One schema parses `process.env` into an `AppConfig` whose type is derived by `z.infer`; `dispatcher.rules` and the harness descriptor are then known statically. Recording the harness on each rule during parsing means the runner never has to guess.

node-config was considered and rejected: it is config-file-oriented, while board and model secrets must stay in env, and its `get()` calls are not statically typed. zod gives typed, validated config from the same env source the app already uses.

### Env isolation and the leak check

> Superseded by [ADR 0004](../adr/0004-model-access-is-explicit.md): model access is a named, harness-neutral `MODEL_GATEWAY` that each harness translates; no host env is forwarded, so per-harness `envKeys` and the leak check are gone.

The model-access env is **per harness**: `config.agentEnv` is built from the *selected* harness's `envKeys` only. At startup, if an env var belonging to a **wired but unselected** harness is present (e.g. `ANTHROPIC_API_KEY` while `AGENT_HARNESS=pi`... when the key is not also in pi's set), the app **errors** rather than silently forwarding a credential that does not belong. Overlaps between harnesses (`ANTHROPIC_API_KEY` legitimately serves both claude and pi) are allowed; keys of harnesses not yet wired (`OPENAI_API_KEY` before codex exists) pass through unforwarded and unflaged.

### Skills staging is harness-aware

The pool content stays **shared** — `SKILL.md` prose and `name`/`description` front-matter are portable across claude / pi (codex needs a front-matter normalization pass, see Out of Scope). What changes per harness is the *target directory* and the *invocation contract*, not the files. The runner stages `skills/pool/<name>` into the descriptor's `skills.dir` inside a disposable config dir and sets `skills.configEnv` to point the harness at it; the same config dir is where the harness writes its transcripts, so the descriptor's `sessionStorage.dir`/`field` keep capture working (the exact generalisation of the Claude ENOENT fix).

### Extensions and config seeds per harness

> Superseded in form by [ADR 0003](../adr/0003-harness-prepares-its-own-run.md): extensions and seeds are no longer descriptor fields but part of the pi adapter (`src/harnesses/pi/`), and `LITELLM_*` / `AGENT_THINKING` are parsed by it, not by `config.ts`. The behaviour described below is unchanged.

Some harnesses need more than env and skills: pi has no built-in LiteLLM gateway support (its provider
only reads env keys pi knows, never Claude's `ANTHROPIC_CUSTOM_HEADERS`) and no built-in subagents —
both shipped as **pi extensions**. Extensions are auto-discovered from `<agentDir>/extensions/` (files
or package roots with a `pi.extensions` manifest), which is exactly the config dir the seam already
stages. The descriptor therefore gains:

```ts
extensions?: {
  dir: (configDir: string) => string;   // pi → <configDir>/extensions
  entries: readonly string[];           // names under extensions/pool/
};
seeds?: "litellm";                       // which config seeds the harness needs
```

- **Vendored pool, like skills.** `extensions/pool/<name>/` holds whole npm package roots
  (`pi-provider-litellm` and `@tintinweb/pi-subagents`). Their runtime dependencies are not
  committed: the root `postinstall` installs them on the host with `npm ci --omit=dev` from each
  package's committed lockfile (only `pi-subagents` has any), so the seatbelt sandbox — disposable
  per card — needs no runtime `pi install` and no npm registry access. The
  docker reference (`~/Workspaces/pi-litellm-sandbox/spec.yaml`) installs the same packages at
  sandbox create time; vendoring is the disposable-sandbox equivalent.
- **Config seeds materialise credentials for packages that read the config dir, not env.** (Since
  [ADR 0004](../adr/0004-model-access-is-explicit.md) they come from `MODEL_GATEWAY=litellm` and `LITELLM_*` only; the
  fallback on Claude's `ANTHROPIC_*` is gone.)
  `pi-provider-litellm` reads `models.json`/`settings.json`, so the runner writes them into the staged
  config dir from host-side config: `baseUrl` (defaults to the gateway `ANTHROPIC_BASE_URL`), the
  `x-litellm-api-key` header (from `LITELLM_*` or the Claude-style `ANTHROPIC_CUSTOM_HEADERS`), and
  the per-run IAP bearer as `apiKey` (the same fresh token the runner already fetches for
  `ANTHROPIC_AUTH_TOKEN`; the sandbox has no gcloud). This mirrors the validated docker setup's
  `models.json` block.
- **Host-side keys, never forwarded as env.** `LITELLM_*` configure the seeds on the host and are
  not part of `envKeys`; the sandbox only ever sees the materialised files.

### Visibility of the harness

The harness joins the model in every place the agent's identity is shown, so a card's history explains *how* it was run:

- **GitHub** `Driver` field = `model@harness` (the claim's `driver` argument).
- **Linear** gets a `claim` implementation that comments the card with the same `driver` at claim time (Linear has no ownership field; the comment is the equivalent surface).
- The dispatcher's start log names the harness next to the sandbox target: `-> builder agent (pi, local sandbox)`.

### Cloud sandbox stays claude-only for now

`defaultSandboxes.cloud` keeps `e2b({ template: "claude" })`. A rule whose harness is not `claude` is rejected when its card targets the cloud sandbox; local (Seatbelt) is the supported surface for `pi` in this iteration.

## User Stories

1. As an operator, I want to pick the harness per deployment via `AGENT_HARNESS` and per role via the rule, so a team can run `builder` on Claude while a future role runs on pi.
2. As an operator, I want model-access env to be forwarded **only** to the harness that uses it, so a `pi` run never inherits credentials meant for another harness, and a misconfigured pairing fails loudly at startup.
3. As a developer, I want the config parsed and typed by a schema, so an invalid harness/env pairing is caught at startup — not at the first card.
4. As a developer, I want the skills pool to stay **one shared copy**, with only the staging target and invocation differing per harness, so we do not duplicate content per harness.
5. As a developer, I want session capture to keep working for every harness, preserving retry resume and usage parsing where the harness supports it.
6. As a user, I want a card's history to show which model **and harness** ran it, on both boards, so odd behaviour can be explained.

## Implementation Decisions

- **Harness table, not a switch scattered in code.** All harness specifics live in one `HARNESSES` descriptor; `runner.ts` and `config.ts` consume it.
- **`satisfies Record<Harness, …>`** makes the table's shape checked by the compiler, so cross-harness leakage is a type error, not a review rabbit hole.
- **zod schema for config**, with `z.infer` giving a static `AppConfig`; secrets remain env-only.
- **Skills pool stays shared and portable** across claude/pi; only `dir` + `configEnv` + invocation semantics are harness-specific.
- **`Driver` and the Linear claim record `model@harness`**; the claim `driver` argument already flows to both boards through the `Board` interface.
- **Default `claude`** everywhere (`AGENT_HARNESS` unset); this ships as pure additive config and changes no current behaviour.
- **`AGENT_THINKING`** (default `"off"`, zod enum `off|minimal|low|medium|high|xhigh`) is passed to the pi provider's `thinking` option; claude ignores it for now (matches Sandcastle's warning that pi's default `medium` is rejected by some models).
- **Capture stays on for pi** (`captureSessions: true`): Sandcastle resumes the session on structured-output retries; only usage *parsing* is claude-only.

## Testing Decisions

- **Unit (public seams, existing fake runner/board patterns):** harness descriptor lookup; that `agentEnv` for a rule contains *only* that harness's `envKeys`; that a wired-but-unselected harness's env var present at startup is rejected; that staged skills land in the descriptor's target dir; that the session-storage override is built from the descriptor's `field`; that config validation rejects an unknown harness and a non-claude harness on the cloud target; that `AGENT_THINKING` defaults to `"off"`.
- **Manual, once during wiring:** one card run end-to-end in a seatbelt sandbox on `pi` to confirm skills discovery and session capture.

## Out of Scope

- `codex` and other harnesses (`cursor`, `copilot`, `opencode`). Codex needs a prompt rewrite (its skills are model-invoked by name, not `/slash` commands) and a front-matter normalization (`display_name`/`short_description` vs `name`/`description`); both are documented limitations, not silent failures.
- Rewriting each skill's procedural prose for full harness neutrality (some skills reference Claude tooling today).
- Switching the Linear workflow (its prompt stays untouched).
- Changing how board or repository credentials are stored.
- Provider families beyond the ones pi ships: `OPENROUTER_API_KEY` is wired (the env-only credential available here); `OPENAI_*` and other providers are deferred — the seam admits them, pi's `envKeys` just does not list them yet.

## Further Notes

- The seam generalises our existing session-capture fix: the descriptor's `sessionStorage.dir`/`field` is the same mechanism, parameterised by harness (`projects` vs `sessions`).
- Harness-specific env key sets may overlap with secrets already used for the board. The descriptor keeps those names harness-scoped so they cannot collide with the board's own credentials, which are never forwarded to the sandbox.
