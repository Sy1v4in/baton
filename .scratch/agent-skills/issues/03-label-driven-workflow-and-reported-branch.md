# 03: Label-driven workflow with the final branch reported by the agent

**What to build:** A card carrying the `spec` label gets the `/implement-spec` delegating prompt, a `task` card gets the `/implement` one — the card's title and description embedded inline, tracker steps skipped (the host claims and publishes). The agent reports the branch its work actually lives on (a spec's integration branch, for instance), and the publisher pushes and opens the pull request for that branch instead of the default `agent/<card-key>`.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] The rule maps card labels to prompts (`spec` → implement-spec, `task` → implement); unknown labels fall back to the rule's default prompt
- [ ] The delegating prompts embed the card content and explicitly skip tracker steps
- [ ] An optional reported branch overrides the default branch for push and pull request
- [ ] The default `agent/<card-key>` branch still applies when the agent reports none
