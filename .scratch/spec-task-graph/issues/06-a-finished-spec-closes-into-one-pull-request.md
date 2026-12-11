# 06: A finished spec closes into one pull request

**What to build:** Once every sub-card of a spec in its claim state is in the done state, the dispatcher closes the spec, whatever the mode. Both adapters can now list a spec's sub-cards in every state, whatever their labels. Closing runs in three steps:

1. An **integrator** run on the integration branch rebases it onto the fetched `origin/main`, builds and runs the checks. This introduces the integrator role, its prompt and its skills manifest.
2. The host pushes the branch with `--force-with-lease` against the tip fetched before the run. A rejected lease restarts the integrator from the new tip, within a bound.
3. The publisher opens the pull request, which references the spec without closing it, or returns the one already open for that branch. The spec moves to `In review` with the link.

The closing run takes a slot like any run. If the integrator reports `blocked` or crashes, or the push or publish fails, the spec moves to `Blocked`. Moving it back to `Ready` claims it and restarts closing. A closing run interrupted by a dispatcher restart makes its spec a stale claim: it never restarts on its own. The spec is in `In progress` throughout. Spec: "A spec in its claim state is reconciled every tick", "Closing a spec is a chain of runs on the spec"; `CONTEXT.md` (Integrator, Stale claim, Run).

**Blocked by:** 05

**Status:** done
**Assignee:** Sylvain Fraïsse

- [x] GitHub and Linear adapters list a spec's sub-cards in every state (stubbed GraphQL)
- [x] When the last sub-card is done, an integrator run starts on the spec's integration branch; it waits for a slot like any run
- [x] After the integrator's `done`, the branch is pushed with a lease and a pull request is opened from it; the spec moves to `In review` with the link
- [x] Publishing returns the already-open pull request for the branch instead of failing
- [x] A rejected lease restarts the integrator from the new tip, within a bound (integration branch module test with real git)
- [x] An integrator `blocked` or crash, or a publish failure, moves the spec to `Blocked`; moving it to `Ready` restarts closing
- [x] A closing run left interrupted by a restart makes the spec a stale claim, moved to `Blocked`
- [x] The integrator run is recorded as a run of the spec, with its role, branch, timeline and transcript

**Landed:** A spec in its claim state whose every sub-card is `Done` is reconciled every tick: it closes into one pull request, whatever the mode. The `IntegrationBranches` seam gains `close`, which pushes the integration branch with `--force-with-lease` against the pre-run tip (still in the remote-tracking ref) and reports a `lease-rejected` instead of throwing; the GitHub publisher now finds an existing open pull request for a branch and returns it, so reopening a spec updates its PR. On the last done sub-card the dispatcher starts a closing **integrator** run on the spec — role `integrator`, its own prompt (`prompts/integrator.md`) and skills manifest (`skills/integrator.json`) — working the integration branch from `origin/agent/<spec-key>`, taking a slot like any run. On `done` the host closes the branch with the lease push and the publisher opens (or returns) the spec's pull request, moving the spec to `In review` with the link. A rejected lease restarts the integrator from the new tip within a bound of 3; an integrator `blocked` or crash, or a push or publish failure, moves the spec to `Blocked`, and moving it back to `Ready` claims and re-closes it. A closing run left `interrupted` by a restart makes the spec a stale claim, moved to `Blocked` — it never resumes on its own. The closing run is an ordinary run of the spec, with its role, branch, timeline and transcript. Verified with `npm run typecheck` and `npm test` (all green), including real-git tests of the lease push (it pushes the branch, and refuses when the remote moved), dispatcher tests with a fake integration seam covering the closing order, the slot wait, the lease restart bound, the blocked/crash/push/publish failures, and the interrupted stale claim, plus a publisher test for the already-open pull request.