# 09: Autopilot chains a spec's sub-cards

**What to build:** While a spec sits in its claim state and carries the `autopilot` label, set by a human, the dispatcher chains it. Every tick, each sub-card that meets all of these conditions is moved to `Ready` and then picked up by the usual path:

- it waits in the board's backlog state;
- it carries the label gate;
- it has no open blocker;
- it is not a nested spec.

Independent sub-cards start in parallel within the slots. A sub-card in `Blocked`, `In review` or `Done` is never promoted, and a sub-card without the label gate is left to humans. Removing `autopilot` stops the promotion while the running sub-cards finish. Adding it to a spec already in `In progress` starts the chaining. Each board module's defaults gain the name of its backlog state, validated at startup, and the label is configurable through `AUTOPILOT_LABEL` (default `autopilot`). Spec: "A spec in its claim state is reconciled every tick"; `CONTEXT.md` (Autopilot).

**Blocked by:** 05, 06

**Status:** ready-for-agent

- [ ] With `autopilot`, a spec's promotable sub-cards move from the backlog state to `Ready`; the next one moves on the tick after its blocker is done
- [ ] Sub-cards outside the backlog state, without the label gate, or with an open blocker are never promoted
- [ ] Removing the label stops promotion; running sub-cards finish and land
- [ ] Adding the label to a spec already in `In progress` starts promotion
- [ ] Backlog state in each board's defaults, validated at startup; `AUTOPILOT_LABEL` overrides the label name
- [ ] README describes the autopilot workflow end to end
