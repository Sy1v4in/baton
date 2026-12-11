# 07: A conflicting sub-card is integrated by an integrator

**What to build:** Sub-cards built in parallel no longer block one another. When landing a sub-card's branch conflicts, the dispatcher starts an **integrator** run on the same card, in the same slot and without moving the card. The integrator resolves the conflict against the integration branch tip, builds and runs the checks, then the host lands again. The sub-card stays in `In progress` throughout, since "not `Done`" means "not integrated". The temporary `Blocked`-on-conflict of ticket 05 goes away.

At most three integrator runs are started for one integration. Past that, or when an integrator reports `blocked` or crashes, the sub-card moves to `Blocked` with the reason. Moving it back to `Ready` re-runs its builder on its existing branch. Spec: "Integrating a sub-card continues its job"; `CONTEXT.md` (Integrator).

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] A conflicting landing starts an integrator run on the sub-card without moving it and without taking a new slot
- [ ] After the integrator's `done`, the host lands again and the sub-card moves to the done state
- [ ] A fourth conflict in a row, or an integrator `blocked` or crash, moves the sub-card to `Blocked` with the reason
- [ ] Each integrator run is its own run of the sub-card in the records, with its role
- [ ] The integrator's sub-card prompt tells it to resolve against the integration branch and report the branch it leaves
