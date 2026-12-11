# 13: A spec with nothing left to deliver moves to `Done`

**What to build:** When every sub-card of a delegated spec in its claim state is `Done`, what the spec still has to deliver decides how it ends, not its mode, since the mode can change along the way. The integration seam gains **undelivered**: whether the fetched integration branch holds commits that the fetched base does not, a missing branch holding none.

- **Undelivered work** (at least one sub-card was integrated under autopilot and not yet shipped): closing runs exactly as today, reviewer, integrator, pull request, then `In review`. This covers a spec that mixed both modes.
- **Nothing to deliver** (every slice reached `main` through its own pull request, or the repository does not publish): the dispatcher moves the spec to the done state, with a comment saying its sub-cards were delivered through their own pull requests. No closing run starts.

The stale-claim rule for an interrupted closing run still applies before closing starts. Spec: "A delegated spec in its claim state is reconciled every tick", "New host seam: the integration branch", "Comments"; ADR 0009; user stories 27, 46, 47.

**Blocked by:** 12

**Status:** ready-for-agent

- [ ] `undelivered` reports commits absent from the base, and nothing for a branch already contained in the base or missing (real git repositories)
- [ ] A spec whose sub-cards were all built without autopilot moves to `Done` with its comment once they are all `Done`, and no closing run starts
- [ ] A spec that mixed both modes, with an integrated sub-card not in `main`, closes into its single pull request and moves to `In review`
- [ ] A spec under autopilot closes exactly as today
- [ ] Without publishing, a spec whose sub-cards are all `Done` moves to `Done`
