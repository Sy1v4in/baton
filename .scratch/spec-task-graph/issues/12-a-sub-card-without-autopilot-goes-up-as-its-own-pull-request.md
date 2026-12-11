# 12: A sub-card without autopilot goes up as its own pull request

**What to build:** A sub-card's mode is fixed when it is claimed: it is under autopilot when its parent is delegated and carries `autopilot` at that moment, and its job keeps that mode until its run ends. Under autopilot nothing changes. Without autopilot, the sub-card is built like a standalone card:

- it forks `agent/<key>` from `origin/main`, and no integration branch is ensured, refreshed or landed on;
- on a builder `done`, the publisher opens its own pull request to `main` and the sub-card moves to its rule's success state (`In review`), with a standalone card's comment and the pull request link;
- no sub-card integrator ever runs for it;
- on a repository that does not publish, it is built there like a standalone card: `publishing disabled` only applies to specs and to sub-cards under autopilot.

Its delegated spec still moves to its claim state when the sub-card is claimed. A sub-card in `In review` keeps blocking the sub-cards it blocks until a human moves it to `Done`. Spec: "Claiming a sub-card fixes its mode and claims its spec", "A sub-card without autopilot is published like a standalone card", "Runs carry their branch and their base"; ADR 0009; user stories 43, 44, 45, 50.

**Blocked by:** 11

**Status:** ready-for-agent

- [ ] A sub-card claimed while its delegated spec has no `autopilot` forks from `origin/main`, publishes its own pull request and moves to `In review`; the integration seam is never called for it
- [ ] A sub-card claimed under autopilot is integrated exactly as today
- [ ] Adding or removing `autopilot` on the spec while a sub-card runs does not change where that sub-card lands
- [ ] A sub-card in `In review` keeps its dependants ignored with `open blocker` until it is `Done`
- [ ] Without publishing, a sub-card without autopilot is built like a standalone card, and one under autopilot is still ignored with `publishing disabled`
- [ ] README and `CONTEXT.md` describe both modes
