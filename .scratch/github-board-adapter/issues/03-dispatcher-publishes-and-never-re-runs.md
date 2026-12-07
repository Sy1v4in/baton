# 03: The dispatcher publishes finished work and never re-runs an agent

**What to build:** When an agent reports `done`, the dispatcher hands the work to an optional publisher before commenting and moving the card; the comment carries the pull request url when a publisher returned one, and a board without a publisher behaves exactly as today. A publish failure is a failure: the card moves to the rule's failure state with an explanation, and no agent is re-run. The old automatic re-queue is removed — any card found in a claim state with no live agent behind it is a stale claim: commented and moved to the failure state, so only a human moving the card back to its trigger state ever re-dispatches it.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A `done` outcome is published before the card moves, and the comment includes the returned pull request url
- [ ] A failing publish sends the card to the failure state with an explanation and never re-runs the agent
- [ ] A stale claim (card in a claim state, no live agent) is commented and moved to the failure state instead of being re-queued
- [ ] A board and runner without a publisher keep the current success/failure flow unchanged
