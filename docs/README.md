# baton documentation

## Guide

| Page | What it covers |
|---|---|
| [Card lifecycle](guide/card-lifecycle.md) | states, runs and outcomes, branches, ignored cards, cancellation, slot order, rules |
| [Specs and autopilot](guide/specs-and-autopilot.md) | sub-cards and their two modes, integration branch, autopilot, closing a spec in one pull request |
| [Boards](guide/boards.md) | the `Board` interface, GitHub Projects v2, Linear, tokens, labels, adding a board |
| [Harnesses and model access](guide/harnesses-and-model-access.md) | `claude` and `pi`, model gateways (Anthropic, OpenRouter, LiteLLM behind an IAP), sandboxes |
| [Agent skills](guide/agent-skills.md) | vendored skills, roles and their prompts |
| [Records and dashboard](guide/records-and-dashboard.md) | what is recorded for each run, redaction, dispatcher status, the dashboard |
| [Development](guide/development.md) | workspace layout and commands |
| [Known limitations](guide/known-limitations.md) | what is untested or not wired yet |

## Reference

- [`CONTEXT.md`](../CONTEXT.md): the glossary (card, spec, sub-card, autopilot, integrator…).
- [`adr/`](adr/): architecture decision records.
- [`specs/`](specs/): the specs features were built from.
- [`agents/`](agents/): conventions for coding agents working on this repository.
