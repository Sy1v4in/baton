# 14: A spec that is not delegated is invisible

**What to build:** Only a delegated spec is the dispatcher's. Today a sub-card's claim moves its spec to the claim state whatever the spec's labels, and the board never lists that spec again in its claim state without the label gate, so it is never reconciled and stays `In progress` forever, silently. From now on a spec that is not delegated is never claimed, moved, reconciled or closed, and its `autopilot` has no effect:

- a delegated sub-card of such a spec is claimed as usual and built without autopilot (ticket 12): it forks from `main`, opens its own pull request and moves to `In review`;
- its spec is left in whatever state it is in;
- the stopping rule only concerns delegated specs, so the job no longer needs to remember whether its spec was ever seen with the label gate (`specCarriedLabelGate` goes).

This replaces the red test written during the branch review ("closes a spec without the label gate once its last sub-card is done, whatever the mode"), whose expected behaviour no longer holds. Spec: "Claiming a sub-card fixes its mode and claims its spec", "Stopping a spec"; ADR 0009; `CONTEXT.md` (Delegated, Spec); user stories 48, 49.

**Blocked by:** 11, 12

**Status:** ready-for-agent

- [ ] A delegated sub-card of a spec without the label gate, moved to `Ready`, is built without autopilot and its spec is never moved, even when the spec carries `autopilot`
- [ ] A spec without the label gate in a claim state is never reconciled: no promotion, no closing, no move to `Done`
- [ ] A spec without the label gate in `Ready` with `autopilot` is never claimed
- [ ] `specCarriedLabelGate` is gone, and stopping a delegated spec still stops its sub-cards' agents
