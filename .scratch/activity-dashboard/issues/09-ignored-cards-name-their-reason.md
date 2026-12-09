# 09: Ignored cards name their reason

**What to build:** Every card in a trigger state that the dispatcher will not take shows up on its board's panel as an **ignored card**, with the condition it misses, so the operator can fix the card instead of guessing. The `Board` contract stops dropping these cards silently: for trigger states, adapters also return the ignored cards with their reason (no label gate, assignee present, `Driver` present, unwatched repository). The GitHub adapter computes them from the items it already reads; the Linear adapter adds one query for trigger-state cards without the label. The dispatcher adds its own reason, a sandbox target the rule's harness does not support, and checks it before the claim, so such a card stays in `Ready` instead of being claimed and blocked. When a running card leaves its claim state, the cancel message names the state it went to and, when the board reports it as ignored, the reason (no more "a state the dispatcher does not watch" for a card in `Ready` with a leftover `Driver`).

On the home page, the Ignored column groups cards by reason with counts, folded by default (prototype variant A). Spec: "Board contract"; `CONTEXT.md` (Ignored card, Dispatch predicate).

**Blocked by:** 07

**Status:** done (merged into `feat/activity-dashboard`)

- [x] GitHub and Linear adapters report ignored trigger-state cards with each of their reasons; claim states keep returning label-gated cards only
- [x] A card whose harness cannot run on its sandbox target is reported as ignored and is never claimed
- [x] Moving a running card to `Ready` with its `Driver` left stops the run with a message naming `Ready` and "Driver present" (regression test)
- [x] The dispatcher status lists ignored cards with their reason, and `/api/boards` groups them by reason with counts
- [ ] The Ignored column shows the groups folded, and expands to the cards with links to their card page — unverified: typechecked and built; not exercised in a browser
- [x] Adapter tests (`fetch` mocked) cover every reason; dispatcher tests cover the pre-claim check and the cancel message
