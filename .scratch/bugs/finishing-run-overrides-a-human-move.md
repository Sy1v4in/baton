# Bug: a finishing run publishes and moves a card a human just moved

**Status:** needs-triage

**Found while:** grilling the activity dashboard (see `docs/specs/activity-dashboard.md`, Further Notes).

**What happens:** Once the agent has reported its result, the dispatcher marks the run as finishing and ignores card moves from then on. If a human moves the card out of its claim state during that window (for example back to `Ready`, or to `Backlog`), the dispatcher still pushes the branch, opens the pull request, and moves the card to the rule's success or failure state, overriding the human's move. The window covers publishing, which retries three times with backoff, so it can last several seconds.

**Expected:** a human move made while the run is finishing is respected: at least the dispatcher does not move the card over it, and ideally it does not publish either, or it reports on the card what it did.

**Where:** the dispatcher's cancellation of moved cards skips runs marked as finishing; the finishing path then publishes and moves without re-reading the card.

**Repro idea:** with the in-memory board and the controlled runner, finish a run, move the card before publishing resolves, and check the card's final state.
