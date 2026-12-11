# 03: Blockers on Linear

**What to build:** The behaviour of ticket 02 on a Linear board. A card in a trigger state blocked by an issue through a Linear `blocks` relation waits as an ignored card (`open blocker`) until every blocker is in the done state. The Linear adapter reports blockers with their state, and the Linear module's defaults name its done state. This ticket proves the Linear API: confirm against the real team that `blocks` relations, in both directions, are readable through GraphQL. If not, report `blocked`. Spec: "Relations come from the native board links".

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] The Linear adapter maps a card's blocking issues, with their state, onto the card (stubbed GraphQL)
- [ ] A Linear card with an open blocker is ignored with `open blocker`, and is claimed once its blockers are done
- [ ] The Linear board's done state is part of its defaults and validated at startup
- [ ] The GraphQL fields used were checked against the real team
