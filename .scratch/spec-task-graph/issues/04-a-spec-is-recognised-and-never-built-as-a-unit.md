# 04: A spec is recognised and never built as a unit

**What to build:** Both adapters report a card's parent and whether it has sub-cards, through GitHub sub-issues and Linear parent/children, and can read one card by id. A card that has sub-cards is a **spec**, whatever its labels. A spec is never handed to a builder:

- **In `Ready` without the `autopilot` label**, it is an ignored card with `spec without autopilot`.
- **In `Ready` with `autopilot`**, it is claimed into `In progress` without any ownership marker (no assignee, no `Driver`). A comment announces the spec started.
- **In its claim state**, it is never a stale claim. Chaining comes in ticket 09.
- **A sub-card that has sub-cards of its own** is ignored as `nested spec`.
- **When the repository does not publish** (ADR 0008), a spec and its sub-cards are ignored as `publishing disabled`.

Spec: "The board reports structure; the dispatcher judges it", "A spec carries no ownership markers"; `CONTEXT.md` (Spec, Sub-card, Driver).

**Blocked by:** 01, 02

**Status:** done
**Assignee:** Sylvain Fraïsse

- [x] GitHub and Linear adapters map parent and "has sub-cards" onto the card, and read a card by id (stubbed GraphQL)
- [x] A `Ready` spec without `autopilot` is ignored with `spec without autopilot`; with it, it is claimed into `In progress` and no builder runs
- [x] Claiming a spec writes no assignee and no `Driver`
- [x] A spec in its claim state with no agent is not turned into a stale claim
- [x] A sub-card with sub-cards is ignored with `nested spec`
- [x] Without publishing, a spec and its sub-cards are ignored with `publishing disabled`; standalone cards are unaffected
- [x] The three reasons are valid in the records and show on the dashboard

**Landed:** the `Card` gains its parent spec (id, key and state) and `hasSubCards`, both mapped by the GitHub adapter (sub-issues and issue parent) and the Linear one (children and parent), and the `Board` interface gains `subCards(cardId)` and `readCard(cardId)` so a sub-card's spec can be judged. The dispatcher judges the structure after the board's own conditions: a sub-card with sub-cards of its own is ignored as `nested spec`, a spec in a trigger state without the `autopilot` label (`AUTOPILOT_LABEL`, default `autopilot`) is ignored as `spec without autopilot`, and a spec or sub-card on a repository that does not publish is ignored as `publishing disabled` — standalone cards are unaffected. A spec with autopilot is claimed into its claim state with no assignee, no `Driver` and no builder, plus a comment announcing the spec started, and a spec in a claim state is never turned into a stale claim. The three reasons are valid in the records and group on the dashboard's Ignored column. Verified with `npm run typecheck` and `npm test` (all green), including GitHub, Linear, dispatcher, config, records and dashboard tests.
