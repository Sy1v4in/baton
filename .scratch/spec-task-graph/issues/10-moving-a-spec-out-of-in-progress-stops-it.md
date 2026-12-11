# 10: Moving a spec out of `In progress` stops it

**What to build:** A spec is one switch for all its work. When it leaves its claim state, or loses the label gate there, the dispatcher stops:

- the agents running on its sub-cards, builders and integrators alike;
- its closing runs.

Each stopped run comments why, naming the spec and where it went. The sub-cards stay in their claim state, so the next tick turns them into stale claims, moved to `Blocked` with the usual comment, and a human re-dispatches each one by moving it back to `Ready`. Done sub-cards stay done, and the integration branch is kept. Spec: "Stopping a spec".

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] Moving a spec out of `In progress` stops every running agent of its sub-cards and its closing run, each with a comment naming the spec's move
- [ ] Removing the label gate from a spec in `In progress` does the same
- [ ] The stopped sub-cards become stale claims on the next tick, moved to `Blocked`
- [ ] Done sub-cards and the integration branch are left untouched
