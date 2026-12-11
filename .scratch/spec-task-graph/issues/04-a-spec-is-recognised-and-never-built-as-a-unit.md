# 04: A spec is recognised and never built as a unit

**What to build:** Both adapters report a card's parent and whether it has sub-cards, through GitHub sub-issues and Linear parent/children, and can read one card by id. A card that has sub-cards is a **spec**, whatever its labels. A spec is never handed to a builder:

- **In `Ready` without the `autopilot` label**, it is an ignored card with `spec without autopilot`.
- **In `Ready` with `autopilot`**, it is claimed into `In progress` without any ownership marker (no assignee, no `Driver`). A comment announces the spec started.
- **In its claim state**, it is never a stale claim. Chaining comes in ticket 09.
- **A sub-card that has sub-cards of its own** is ignored as `nested spec`.
- **When the repository does not publish** (ADR 0008), a spec and its sub-cards are ignored as `publishing disabled`.

Spec: "The board reports structure; the dispatcher judges it", "A spec carries no ownership markers"; `CONTEXT.md` (Spec, Sub-card, Driver).

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] GitHub and Linear adapters map parent and "has sub-cards" onto the card, and read a card by id (stubbed GraphQL)
- [ ] A `Ready` spec without `autopilot` is ignored with `spec without autopilot`; with it, it is claimed into `In progress` and no builder runs
- [ ] Claiming a spec writes no assignee and no `Driver`
- [ ] A spec in its claim state with no agent is not turned into a stale claim
- [ ] A sub-card with sub-cards is ignored with `nested spec`
- [ ] Without publishing, a spec and its sub-cards are ignored with `publishing disabled`; standalone cards are unaffected
- [ ] The three reasons are valid in the records and show on the dashboard
