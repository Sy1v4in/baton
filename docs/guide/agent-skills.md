# Agent skills

The skills mounted in the sandbox are **vendored in this repository**, not copied from the workstation: one canonical copy per skill under `packages/dispatcher/skills/pool/<name>/`, and one manifest per agent role (`packages/dispatcher/skills/<role>.json`) listing exactly the skills the sandbox exposes.

| Role | Status | Prompt (`packages/dispatcher/prompts/`) | Delegates to |
|---|---|---|---|
| `builder` | active, behind the default rule | `builder.md` | `/implement` |
| `reviewer` | chained by the dispatcher when a spec closes | `reviewer.md` | `/code-review` |
| `integrator` | chained by the dispatcher to integrate a sub-card or close a spec | `integrator-sub-card.md`, `integrator.md` | — |
| `griller` | ready (manifest and pool), no dispatch rule yet | — | — |

See [Specs and autopilot](specs-and-autopilot.md) for when the reviewer and the integrator run.

## Origin

The skills come from Matt Pocock's [ask-matt](https://github.com/mattpocock) ecosystem, adapted here to be:

- **tracker-neutral**: claiming, pushing and opening the pull request stay with the host (ADR 0001); the agent commits on the branch the host gave it and only reports `{status, summary}`;
- **model-invocable**: the `disable-model-invocation` flag is removed, since in the sandbox the delegating prompt orders the invocation.

Attribution: this content is derived from the ask-matt skills.

The `pi` harness also ships vendored extensions: see [Harnesses and model access](harnesses-and-model-access.md#pi-extensions).
