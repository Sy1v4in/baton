# 10: Moving a spec out of `In progress` stops it

**What to build:** A spec is one switch for all its work. When it leaves its claim state, or loses the label gate there, the dispatcher stops:

- the agents running on its sub-cards, builders and integrators alike;
- its closing runs.

Each stopped run comments why, naming the spec and where it went. The sub-cards stay in their claim state, so the next tick turns them into stale claims, moved to `Blocked` with the usual comment, and a human re-dispatches each one by moving it back to `Ready`. Done sub-cards stay done, and the integration branch is kept. Spec: "Stopping a spec".

**Blocked by:** 06

**Status:** done
**Assignee:** Sylvain Fraïsse

- [x] Moving a spec out of `In progress` stops every running agent of its sub-cards and its closing run, each with a comment naming the spec's move
- [x] Removing the label gate from a spec in `In progress` does the same
- [x] The stopped sub-cards become stale claims on the next tick, moved to `Blocked`
- [x] Done sub-cards and the integration branch are left untouched

**Landed:** in `packages/dispatcher/src/dispatcher.ts`, `cancelMovedCards` now also stops a running sub-card's agent, builder or integrator, when its spec is no longer listed in the sub-card rule's claim state with the label gate. The comment names the spec and where it went (`whyStopped` takes the subject, and a closing run on the spec names the spec too). To see where a spec went, `tick` passes `runningCardsAndTheirSpecs()` as `CardQuery.running`, so every adapter reports a departed spec like a departed running card, without adapter changes. A stopped sub-card stays in its claim state and becomes a stale claim on the next tick (ADR 0002). A spec that a sub-card's claim moved to its claim state without the label gate can't lose it: the job remembers whether its spec was ever seen qualifying (`specCarriedLabelGate`), and until then only leaving the claim state stops it. README and CONTEXT.md describe stopping a spec. Verified with `npm run typecheck` and `npm test` (all green). Dispatcher tests cover: a spec moved out of its claim state, a spec losing the label gate, every running sub-card stopped (integrators too) with done sub-cards and the integration branch untouched, closing runs stopped on a move or a lost gate, a spec that never carried the gate, and sub-cards kept running while the spec stays put. Mutating each condition fails at least one test.
