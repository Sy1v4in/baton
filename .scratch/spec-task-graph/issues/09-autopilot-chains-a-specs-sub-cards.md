# 09: Autopilot chains a spec's sub-cards

**What to build:** While a spec sits in its claim state and carries the `autopilot` label, set by a human, the dispatcher chains it. Every tick, each sub-card that meets all of these conditions is moved to `Ready` and then picked up by the usual path:

- it waits in the board's backlog state;
- it carries the label gate;
- it has no open blocker;
- it is not a nested spec.

Independent sub-cards start in parallel within the slots. A sub-card in `Blocked`, `In review` or `Done` is never promoted, and a sub-card without the label gate is left to humans. Removing `autopilot` stops the promotion while the running sub-cards finish. Adding it to a spec already in `In progress` starts the chaining. Each board module's defaults gain the name of its backlog state, validated at startup, and the label is configurable through `AUTOPILOT_LABEL` (default `autopilot`). Spec: "A spec in its claim state is reconciled every tick"; `CONTEXT.md` (Autopilot).

**Blocked by:** 05, 06

**Status:** done
**Assignee:** Sylvain Fraïsse

- [x] With `autopilot`, a spec's promotable sub-cards move from the backlog state to `Ready`; the next one moves on the tick after its blocker is done
- [x] Sub-cards outside the backlog state, without the label gate, or with an open blocker are never promoted
- [x] Removing the label stops promotion; running sub-cards finish and land
- [x] Adding the label to a spec already in `In progress` starts promotion
- [x] Backlog state in each board's defaults, validated at startup; `AUTOPILOT_LABEL` overrides the label name
- [x] README describes the autopilot workflow end to end

**Landed:** in `packages/dispatcher/src/dispatcher.ts`, `reconcileSpec` now promotes a spec's frontier (`promoteFrontier`) every tick while the spec carries the autopilot label: every sub-card in the backlog state that carries the label gate, has no open blocker and has no sub-cards of its own is moved to the spec rule's trigger state (`Ready`), and the usual path claims it on a later tick within the slots. Each failed move is logged without holding back the other sub-cards. The open-blocker and label-gate predicates (`hasOpenBlocker`, `carriesLabelGate`) are shared by dispatch, promotion and cancellation. Each board module's defaults gain `backlog` (`Backlog` on GitHub and Linear), carried as `DispatcherConfig.backlogState` and checked by `validateConfig` at startup; `AUTOPILOT_LABEL` already set the label name. The README describes the autopilot workflow end to end, and CONTEXT.md's State entry names `Backlog`. Verified with `npm run typecheck` and `npm test` (all green). The dispatcher tests cover these cases: promotion and parallel start within the slots, the next sub-card promoted on the tick after its blocker is done, no promotion outside the backlog state or without the label gate, with an open blocker or as a nested spec, removing the label while the running sub-card lands, adding the label to a spec already in progress, and a configured label name. Mutating each promotion condition fails at least one test. Config and rules tests cover the backlog defaults and the startup refusal of a missing backlog state.
