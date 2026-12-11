# 07: A conflicting sub-card is integrated by an integrator

**What to build:** Sub-cards built in parallel no longer block one another. When landing a sub-card's branch conflicts, the dispatcher starts an **integrator** run on the same card, in the same slot and without moving the card. The integrator resolves the conflict against the integration branch tip, builds and runs the checks, then the host lands again. The sub-card stays in `In progress` throughout, since "not `Done`" means "not integrated". The temporary `Blocked`-on-conflict of ticket 05 goes away.

At most three integrator runs are started for one integration. Past that, or when an integrator reports `blocked` or crashes, the sub-card moves to `Blocked` with the reason. Moving it back to `Ready` re-runs its builder on its existing branch. Spec: "Integrating a sub-card continues its job"; `CONTEXT.md` (Integrator).

**Blocked by:** 06

**Status:** done
**Assignee:** Sylvain Fraïsse

- [x] A conflicting landing starts an integrator run on the sub-card without moving it and without taking a new slot
- [x] After the integrator's `done`, the host lands again and the sub-card moves to the done state
- [x] A fourth conflict in a row, or an integrator `blocked` or crash, moves the sub-card to `Blocked` with the reason
- [x] Each integrator run is its own run of the sub-card in the records, with its role
- [x] The integrator's sub-card prompt tells it to resolve against the integration branch and report the branch it leaves

**Landed:** a conflicting landing no longer sends a sub-card to `Blocked`. In `packages/dispatcher/src/dispatcher.ts`, a done sub-card goes through `integrate`: it lands the branch, and on a conflict hands the branch to an integrator run — in the same slot, the card unmoved — until it lands or the bound is reached. Each integrator opens its own run of the sub-card (the card's number keeps counting) with the `integrator` role, works the sub-card's branch against the integration branch from `origin/<integration-branch>`, and is announced by its own "Run started" comment. After its `done` the host lands again; at most three integrator runs resolve one integration, and a fourth conflict, or an integrator `blocked`/crash, moves the sub-card to `Blocked` with the reason (its spec stays in progress). A stopped integrator leaves the card where a human moved it. The sub-card integrator keeps a sub-card's rule under its own role and a dedicated prompt, `prompts/integrator-sub-card.md`, which names the integration branch and tells it to resolve against it and report the branch it leaves. The runner now lets a role pass extra prompt values (`AgentJob.promptArgs`), which carries `INTEGRATION_BRANCH`. Verified with `npm run typecheck` and `npm test` (all green), including dispatcher tests with a fake integration seam: conflict starts the integrator and lands after its done; a fourth conflict, an integrator `blocked`, and an integrator crash each block the sub-card; the integrator holds the card's slot; each integrator is a distinct `integrator` run in the records.
