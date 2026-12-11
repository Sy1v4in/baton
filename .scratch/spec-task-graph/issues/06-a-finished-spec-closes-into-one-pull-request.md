# 06: A finished spec closes into one pull request

**What to build:** Once every sub-card of a spec in its claim state is in the done state, the dispatcher closes the spec, whatever the mode. Both adapters can now list a spec's sub-cards in every state, whatever their labels. Closing runs in three steps:

1. An **integrator** run on the integration branch rebases it onto the fetched `origin/main`, builds and runs the checks. This introduces the integrator role, its prompt and its skills manifest.
2. The host pushes the branch with `--force-with-lease` against the tip fetched before the run. A rejected lease restarts the integrator from the new tip, within a bound.
3. The publisher opens the pull request, which references the spec without closing it, or returns the one already open for that branch. The spec moves to `In review` with the link.

The closing run takes a slot like any run. If the integrator reports `blocked` or crashes, or the push or publish fails, the spec moves to `Blocked`. Moving it back to `Ready` claims it and restarts closing. A closing run interrupted by a dispatcher restart makes its spec a stale claim: it never restarts on its own. The spec is in `In progress` throughout. Spec: "A spec in its claim state is reconciled every tick", "Closing a spec is a chain of runs on the spec"; `CONTEXT.md` (Integrator, Stale claim, Run).

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] GitHub and Linear adapters list a spec's sub-cards in every state (stubbed GraphQL)
- [ ] When the last sub-card is done, an integrator run starts on the spec's integration branch; it waits for a slot like any run
- [ ] After the integrator's `done`, the branch is pushed with a lease and a pull request is opened from it; the spec moves to `In review` with the link
- [ ] Publishing returns the already-open pull request for the branch instead of failing
- [ ] A rejected lease restarts the integrator from the new tip, within a bound (integration branch module test with real git)
- [ ] An integrator `blocked` or crash, or a publish failure, moves the spec to `Blocked`; moving it to `Ready` restarts closing
- [ ] A closing run left interrupted by a restart makes the spec a stale claim, moved to `Blocked`
- [ ] The integrator run is recorded as a run of the spec, with its role, branch, timeline and transcript
