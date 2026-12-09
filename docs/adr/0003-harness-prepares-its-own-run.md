# A harness prepares its own run

Each harness is an adapter behind one seam (`packages/dispatcher/src/harnesses/harness.ts`): given a card's rule, the role's skills and the per-run host bearer, it stages its config home on the host and returns the mounts and env the sandbox should export, a function that builds the agent once the sandbox env is known, and a cleanup. Everything specific to one harness lives in its own directory (`packages/dispatcher/src/harnesses/claude/`, `packages/dispatcher/src/harnesses/pi/`): env keys, config-home layout, session-capture override, extensions, config seeds, its own host-side settings (`AGENT_THINKING`, `LITELLM_*` for pi). The runner knows only `prepare` / `agent` / `dispose`.

This replaces the `HARNESSES` descriptor table of the harness-seam RFC. The table was data the runner interpreted: every new harness mechanism (extensions, litellm seeds, thinking, bearer destination) cost a descriptor field plus a branch in `runner.ts`, `seeds.ts` looked shared while only producing pi files, and staging could only be tested through a full Sandcastle run.

Rejected: a generic "config seeds" seam shared across harnesses. Only pi needs seeds today, so such a seam would have one adapter, which makes it hypothetical. A harness that needs config files writes them in its own `prepare`; the copy and write helpers it shares with the others stay in `packages/dispatcher/src/harnesses/staging.ts`. If a second harness ever consumes the same LiteLLM wiring, `pi/litellm.ts` moves up a level then.

Trade-off accepted: a harness's settings are parsed only when a rule runs on it, so an invalid `AGENT_THINKING` no longer fails startup on a claude-only deployment.
