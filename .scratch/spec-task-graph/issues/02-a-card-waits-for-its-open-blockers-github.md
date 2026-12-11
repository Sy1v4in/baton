# 02: A card waits for its open blockers (GitHub)

**What to build:** On a GitHub board, a card in `Ready` that another card blocks, through GitHub's native issue dependencies, does not start while any blocker is not `Done`. It is an **ignored card** with the reason `open blocker`, shown in the dispatcher status and on the dashboard. On the first tick after its last blocker reaches `Done`, it is claimed as usual. The rule applies to every card, standalone or not, and a blocker outside the card's spec counts like any other.

The GitHub adapter reports each card's blockers with their current state, and the dispatcher judges them after the board's own conditions. The board module's defaults gain the name of its done state, and startup refuses a board that lacks it. This ticket is also where the GitHub API is proven: confirm against the real board that issue dependencies are readable through GraphQL. If they are not, stop and report `blocked` with what is readable instead. Spec: "The board reports structure; the dispatcher judges it", "The dispatch predicate grows four ignored reasons"; `CONTEXT.md` (Blocker).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The GitHub GraphQL `blockedBy`/`blocking` connection fields are proven readable against the real `psst` project (issue #3 is blocked by #2; both are items on the project)
- [x] The GitHub adapter maps a card's "blocked by" issues, with their state, onto the card (stubbed GraphQL, literal payloads)
- [x] A `Ready` card with a blocker not in the done state is ignored with `open blocker` and is never claimed
- [x] The same card is claimed on the first tick after its last blocker reaches the done state
- [x] `open blocker` is a valid ignored reason in the records and shows on the dashboard's Ignored column
- [x] The GitHub board's done state is part of its defaults; startup fails when the board has no such state
- [x] The GraphQL fields used were checked against the real project (noted in the commit or the ticket)

**Landed:** the GitHub adapter reads each card's `blockedBy` issues (with their Status) from the project's items and maps them onto the card as `blockedBy`; the dispatcher reads a card's blockers after the board's own conditions and ignores it with `open blocker` while any blocker is not the board's done state, claiming it on the first tick after its last blocker reaches `Done`. `open blocker` is a valid ignored reason in the records and shows on the dashboard. Each board's defaults gain its done state (`Done` on GitHub and Linear) and `validateConfig` refuses a board without it. The GraphQL `blockedBy`/`blocking` connection fields were checked against the real `psst` project (issue #3 is blocked by #2). Verified with `npm run typecheck`, `npm test` (all green), including GitHub, dispatcher, rules and config tests.
