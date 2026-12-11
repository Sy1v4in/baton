# 03: Blockers on Linear

**What to build:** The behaviour of ticket 02 on a Linear board. A card in a trigger state blocked by an issue through a Linear `blocks` relation waits as an ignored card (`open blocker`) until every blocker is in the done state. The Linear adapter reports blockers with their state, and the Linear module's defaults name its done state. This ticket proves the Linear API: confirm against the real team that `blocks` relations, in both directions, are readable through GraphQL. If not, report `blocked`. Spec: "Relations come from the native board links".

**Blocked by:** 02

**Status:** done

- [x] The Linear adapter maps a card's blocking issues, with their state, onto the card (stubbed GraphQL)
- [x] A Linear card with an open blocker is ignored with `open blocker`, and is claimed once its blockers are done
- [x] The Linear board's done state is part of its defaults and validated at startup
- [x] The GraphQL fields used were checked against the real team

**Landed:** the Linear adapter reads each card's incoming `blocks` relations (its `inverseRelations`) and maps every `blocks`-typed relation's source issue, with its state, onto the card as `blockedBy`. The dispatcher's board-agnostic `open blocker` rule (ticket 02) then keeps a trigger-state card with any blocker not in the done state as an ignored card, claiming it on the first tick after its last blocker reaches `Done` — its MEN tests already cover Linear-shaped cards. The MEN defaults name `Done` as the done state (now asserted in the config tests) and `validateConfig` refuses a board without it. The GraphQL fields (`inverseRelations`, `IssueRelation.type`, `Issue.state`) were checked against the real MEN team, where MEN-484 blocks MEN-485/486/487 and MEN-485 is blocked by MEN-484, readable in both directions, and against the live API schema (introspection). Verified with `npm run typecheck` and `npm test` (all green).
