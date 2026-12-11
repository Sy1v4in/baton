# 11: A card says what it needs, never its labels

**What to build:** A label is only how a board expresses a need. `Card` stops exposing `labels` and exposes the needs the dispatcher judges instead:

- `delegated`: the team handed the card to agents (the label gate);
- `autopilot`: the spec chains its sub-cards (`AUTOPILOT_LABEL`);
- `target`: the sandbox the card runs in, `local` or `cloud` (`CLOUD_LABEL`).

The card's parent carries `delegated` and `autopilot` too, so that a sub-card's mode can be read at its claim without another board read (ticket 12). The label names move from the dispatcher's configuration to the board's, and the GitHub, Linear and in-memory adapters are the only code that reads labels. No behaviour changes. Spec: "A card says what it needs, never its labels"; `CONTEXT.md` (Delegated, Label gate, Autopilot).

**Blocked by:** none

**Status:** ready-for-agent

- [ ] `Card` has `delegated`, `autopilot` and `target` and no `labels`; its parent has `delegated` and `autopilot`
- [ ] The dispatcher reads no label name anywhere: the label gate, `AUTOPILOT_LABEL` and `CLOUD_LABEL` are part of the board's configuration, with the same defaults and environment variables as today
- [ ] The GitHub and Linear adapters map the configured labels onto the card and its parent (stubbed GraphQL)
- [ ] Every existing dispatcher, adapter, config and dashboard test passes unchanged in behaviour
