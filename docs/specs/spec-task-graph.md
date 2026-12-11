# Spec: the dispatcher owns a spec's task graph

Status: ready-for-agent (grilled with the user; vocabulary in `CONTEXT.md`, decision in `docs/adr/0009-the-dispatcher-owns-the-spec-task-graph.md`)

## Problem Statement

The user plans multi-session work as a spec split into tracer-bullet sub-cards, published on the board as sub-issues linked by "blocked by" relations. Today a card labelled `spec` goes to one builder run that drives `/implement-spec`, and that agent orchestrates the whole spec inside its sandbox. It computes the frontier, runs implementer subagents, merges them onto an integration branch and reviews the result. The board never sees the sub-cards move. No sub-card has its own run, state, `Blocked` or cancellation, and the dashboard shows one opaque run for the whole spec. The agent cannot even read the sub-cards, because it receives only the card's title and description. The orchestration this project exists to take out of the agent is back inside the agent.

The obvious fix, a pull request per sub-card, ties the pace of a spec to the user. A spec left in `Ready` overnight would stall at its first sub-card, waiting for a human to review and merge it. The user wants a spec to build completely on its own, without being blocked by conflicts between sub-cards built in parallel. They want one review of the whole spec at the end, and a board that shows the real progress of the work at every moment.

## Solution

The dispatcher walks the spec's graph on the board, one card at a time, and every card stays a switch.

- A **spec** is a card that has sub-cards. It is never built as a single unit.
- **Switching a sub-card on** (moving it to `Ready`) builds that sub-card alone, and moves its spec to `In progress` so that the board shows the work under it.
- A spec in `In progress` that carries the **`autopilot`** label, set by a human, makes the dispatcher **chain** the spec. Every sub-card waiting in the backlog, carrying the label gate and with no open blocker, is moved to `Ready` and picked up by the usual path.
- A card with an **open blocker** waits in `Ready` as an ignored card until the blocker is `Done`.
- Each sub-card forks from the spec's **integration branch** on the remote. When its builder reports `done`, the host rebases it onto the integration branch tip and pushes fast-forward, and the sub-card moves to `Done` without a pull request, which unblocks the sub-cards it blocks. A rebase that conflicts goes to an **integrator** agent, which resolves the conflict, builds and runs the checks. Sub-cards built in parallel never block one another.
- **When every sub-card is `Done`**, the dispatcher closes the spec in three steps, with the spec in `In progress` throughout:
  1. a **reviewer** run applies `/code-review` fixes across the whole spec;
  2. an **integrator** run rebases the integration branch onto `origin/main`, builds and runs the checks;
  3. the host opens the spec's single pull request and moves the spec to `In review`.
- A card with neither a parent nor sub-cards behaves as it does today: it builds and opens its own pull request.

## User Stories

1. As a user, I want a card that has sub-cards to be treated as a spec whatever its labels, so that a spec can never be built as a single unit by mistake.
2. As a user, I want a card with neither a parent nor sub-cards to be built and published exactly as today, so that my standalone cards are unaffected.
3. As a user, I want a card labelled `spec` but without sub-cards to be built like any standalone card, so that the old label no longer changes behaviour.
4. As a user, I want to switch on a single sub-card by moving it to `Ready`, so that I can build a spec slice by slice when I choose to.
5. As a user, I want a sub-card I switch on alone to build only itself, so that switching on one sub-card never starts the whole spec.
6. As a user, I want the spec to move to `In progress` as soon as one of its sub-cards is claimed, so that the board shows the work underway under it.
7. As a user, I want to put the `autopilot` label on a spec in `In progress`, so that the dispatcher chains its remaining sub-cards without me.
8. As a user, I want a spec in `Ready` with `autopilot` to be claimed into `In progress` and start chaining, so that one move builds the whole spec.
9. As a user, I want a spec in `Ready` without `autopilot` to be an ignored card that names the missing label, so that nothing happens silently.
10. As a user, I want to remove `autopilot` from a spec to stop the chaining while the running sub-cards finish, so that I can pause a spec without losing work.
11. As a user, I want moving a spec out of `In progress` to stop the agents of its sub-cards and its closing runs, so that one move stops the whole spec.
12. As a user, I want autopilot to promote only sub-cards waiting in the backlog state, so that a `Blocked`, `In review` or `Done` sub-card is never re-run automatically.
13. As a user, I want autopilot to promote only sub-cards that carry the label gate, so that I can keep some slices of a spec as human work.
14. As a user, I want a sub-card without the label gate to be left alone, with the sub-cards it blocks waiting until a human moves it to `Done`, so that human and agent slices mix in one spec.
15. As a user, I want sub-cards with no open blocker to start in parallel within the dispatcher's slots, so that a spec builds as fast as its graph allows.
16. As a user, I want a card in `Ready` with an open blocker to wait there as an ignored card naming the blocker, so that I can queue work early without it starting on missing code.
17. As a user, I want a blocked card to start on the first tick after its last blocker reaches `Done`, so that the queue drains on its own.
18. As a user, I want a blocker outside the card's spec to count like any other, so that cross-spec ordering is respected.
19. As a user, I want blockers to apply to standalone cards too, so that "blocked by" means the same thing everywhere on the board.
20. As a user, I want the spec's integration branch to be created on `origin` from the fetched `main` when its first sub-card starts, so that every sub-card shares one starting point.
21. As a user, I want each sub-card to fork from the fetched integration branch on the remote, so that it starts with the code of every sub-card integrated before it.
22. As a user, I want a finished sub-card to be rebased onto the integration branch tip and pushed fast-forward, so that the integration branch stays linear and is on the remote after every integration.
23. As a user, I want an integrated sub-card to move to `Done` with a comment summarising its work and naming the integration branch, so that I can follow the spec slice by slice without pull requests.
24. As a user, I want a sub-card whose rebase conflicts to get an integrator run that resolves the conflict, builds and runs the checks, so that parallel sub-cards never block one another.
25. As a user, I want the sub-card to stay in `In progress` while its integrator runs, so that "not yet `Done`" keeps meaning "not yet integrated".
26. As a user, I want commits I push to the integration branch myself to be kept, with the next sub-card rebased onto them, so that I can rework a spec from any machine.
27. As a user, I want the spec to be closed automatically once every sub-card is `Done`, whatever the mode, so that I never have to switch a finished spec on again.
28. As a user, I want a reviewer run to review the whole spec against its description and apply its fixes before anything else, so that the cross-slice review improves the code before I see it.
29. As a user, I want an integrator run to rebase the integration branch onto the fetched `main`, build and run the checks after the reviewer, so that the branch I review is up to date and green.
30. As a user, I want the host to open one pull request from the integration branch and move the spec to `In review`, so that I review a whole spec once.
31. As a user, I want the spec's pull request to reference the spec without closing it, like every pull request the dispatcher opens, so that the board keeps the decision to close.
32. As a user, I want a sub-card whose builder or integrator fails to move to `Blocked` with its reason, while its spec stays in `In progress`, so that the problem shows on the sub-card where it lives.
33. As a user, I want the independent sub-cards of a spec to keep building when one sub-card is `Blocked`, so that one failure does not stop the rest.
34. As a user, I want a failed closing run to move the spec to `Blocked` with its reason, so that `In review` always means rebased and green.
35. As a user, I want moving a `Blocked` spec back to `Ready` to restart its closing from the reviewer, so that recovery is the same human move as for any card.
36. As a user, I want a spec in `In progress` with no agent behind it to stay live while any of its sub-cards is not `Done`, so that a spec is never mistaken for a stale claim.
37. As a user, I want a closing run interrupted by a dispatcher restart to make its spec a stale claim, so that no run ever restarts on its own.
38. As a user, I want a sub-card that has sub-cards of its own to be an ignored card that names it a nested spec, so that unsupported structures are refused openly.
39. As a user, I want a spec and its sub-cards to be ignored cards when the repository does not publish, so that a spec never runs without a remote to integrate on.
40. As a user, I want the dashboard to show the new ignored reasons, so that I can see why a card does not move.
41. As a user, I want the reviewer and integrator runs to appear as runs of their card, with their own timeline and transcript, so that I can see what each agent did.
42. As a user, I want the dispatcher to refuse to start when the board lacks the backlog or done state it needs, so that a misconfigured board fails loudly.

## Implementation Decisions

- **The board reports structure; the dispatcher judges it.** A `Card` gains three things: its parent spec, whether it has sub-cards, and its blockers, each with its key and current state. The `Board` interface gains two reads. One returns a spec's sub-cards in every state, whatever their labels. The other reads one card by id, so that a sub-card's spec can be judged. Every rule that relates cards to each other lives in the dispatcher, in one place, and the adapters only translate:
  - spec or sub-card;
  - open blocker;
  - nested spec;
  - autopilot;
  - all sub-cards `Done`.

  The adapters keep judging the conditions they already own: the label gate, the repository and the ownership markers.
- **Relations come from the native board links.** On GitHub, sub-issues give the parent and the sub-cards, and issue dependencies give the blockers. On Linear, parent and children give the structure, and `blocks` relations give the blockers. The order of sub-issues is ignored.
- **The board knows its backlog and done states.** Each board module's defaults gain the name of its backlog state, the only state autopilot promotes from, and of its done state. Startup validation checks that both exist on the board. The autopilot label is configurable (`AUTOPILOT_LABEL`) and defaults to `autopilot`.
- **The dispatch predicate grows four ignored reasons, judged by the dispatcher after the board's.** These are an open blocker, a nested spec, a spec without autopilot, and publishing disabled for a spec or a sub-card. The records' ignored-reason schema gains them, and the dashboard shows them like the existing reasons.
- **A spec in its claim state is reconciled every tick, level-triggered.**
  - A spec is never a stale claim while any sub-card is not `Done`.
  - While it carries `autopilot`, the frontier is promoted. This is every sub-card in the backlog state that carries the label gate, has no open blocker and is not a nested spec.
  - Once every sub-card is `Done` and no closing run is alive, closing starts, unless the spec's latest closing run was interrupted. In that case the spec is a stale claim and goes to `Blocked`.
- **Claiming a sub-card claims its spec.** When a sub-card is claimed and its spec is not in its claim state, the dispatcher moves the spec there.
- **A spec carries no ownership markers.** Neither the spec's own claim from `Ready` nor this move writes an assignee or a `Driver`: no agent is handed a spec, so there is no `model@harness` to name. Its closing runs announce their driver in their "Run started" comment like any run, and resuming a `Blocked` spec is only moving it back to `Ready`.
- **Stopping a spec.** When a spec leaves its claim state or loses the label gate, the dispatcher stops its closing runs and the agents of its sub-cards. Those sub-cards are left in their claim state, so the next tick turns them into stale claims (`Blocked`, with the usual comment). Removing `autopilot` only stops the promotion.
- **New host seam: the integration branch.** A host-side module owns the git work on a spec's integration branch, `agent/<spec-key>` on `origin`, and never touches the branch checked out in `REPO_PATH` (ADR 0005). Its interface:
  - **ensure**: creates the branch on `origin` from the fetched base when it is missing;
  - **refresh**: fetches it before a sub-card forks;
  - **land**: rebases a branch onto the fetched tip and pushes fast-forward. Its result is `landed`, or `conflict` with the conflicting files. A rejected fast-forward (someone pushed) refetches and rebases again, within a bound;
  - **close**: pushes the integration branch with `--force-with-lease` against the tip fetched before the closing integrator.

  Pushes reuse the publisher's bounded retries. Without publishing (ADR 0008), the module is absent, and specs and sub-cards are ignored with `publishing disabled`.
- **Runs carry their branch and their base.** An `AgentJob` names the branch the agent works on and the ref a new branch forks from, instead of the runner deriving them from the card. Each role starts from a different place:
  - a builder of a standalone card works on `agent/<key>` from `origin/main`;
  - a builder of a sub-card works on `agent/<key>` from `origin/agent/<spec-key>`;
  - an integrator of a sub-card works on the sub-card's branch;
  - the reviewer and the closing integrator of a spec work on the integration branch.

  An existing branch keeps its history, as today.
- **Integrating a sub-card continues its job.** After a builder `done`, the dispatcher lands the sub-card's branch. If it lands, the sub-card moves to the done state with its report. If it conflicts, the dispatcher starts an `integrator` run on the same card, in the same slot and without moving the card, then lands again. At most three integrator runs are started per integration. Past that, or on an integrator `blocked` or crash, the sub-card goes to `Blocked`.
- **Closing a spec is a chain of runs on the spec.**
  1. A `reviewer` run on the integration branch. It is given the spec's title and description and reviews the diff against the base. Its commits are landed like a sub-card's.
  2. An `integrator` run that rebases onto the fetched `origin/main`, builds and runs the checks.
  3. The host closes the branch with the lease push. A rejected lease restarts the closing integrator from the new tip, within the same bound.
  4. The publisher opens the pull request, or returns the one already open for that branch, so that reopening a spec after `In review` updates its pull request. The spec moves to its success state.

  Closing runs take a slot like any run and wait for one. Any failure in the chain moves the spec to `Blocked`. Moving it back to `Ready` claims it and restarts closing from the reviewer.
- **Prompts and skills follow the role, not a label.** `promptByLabel` and the `spec` prompt are removed. The builder always drives `/implement`, which already runs `/code-review` per card. New prompts are added: the reviewer's closing prompt, and the integrator's prompts for a sub-card and for a spec. Both roles report the same `{status, summary}` result. `/implement-spec` leaves the builder manifest and the skills pool. The existing reviewer manifest is used, and an integrator manifest is added.
- **Run records name the role.** Reviewer and integrator runs are ordinary runs of their card, with their role, branch, timeline and transcript, and their run number continues the card's count. The dispatcher status is unchanged: a live spec without a running closing run has no verdict of its own.
- **Comments.** A sub-card's done comment names the integration branch and its commits instead of a pull request. A spec gets a comment when it is claimed or moved to its claim state, when closing starts, and with the pull request link when it moves to `In review`.

## Testing Decisions

- **What makes a good test.** It checks only external behaviour through a public seam, with expected values from an independent source: board states, comments, git refs on a real remote, and literal GraphQL payloads. It never checks implementation details. Seams confirmed with the user:
  1. **`Dispatcher`, the main seam.** `tick()` driven with an `InMemoryBoard` that holds parents, sub-cards and blockers, with a `ControlledRunner` that tells roles apart, and with a fake of the integration branch seam. It covers:
     - spec detection;
     - the four ignored reasons;
     - promotion under autopilot, and its limits (backlog state only, label gate, open blockers);
     - claiming a sub-card claims its spec;
     - landed means `Done`, and unblocks the next sub-card on the next tick;
     - a conflict starts an integrator in the same slot, and is `Blocked` past the bound;
     - closing order (reviewer, then integrator, then pull request, then `In review`);
     - closing failures go to `Blocked`, and `Ready` restarts from the reviewer;
     - a spec is not a stale claim, but an interrupted closing run makes it one;
     - stopping a spec stops its sub-cards' agents;
     - standalone cards are unchanged.

     Prior art: the existing dispatcher tests drive `InMemoryBoard` with `ControlledRunner` and assert board state, comments and records.
  2. **The integration branch module, against real git repositories in a temporary directory** (an origin and a host clone). It covers:
     - ensure creates the branch from the base, and keeps an existing one;
     - land rebases and fast-forwards;
     - land reports a conflict with its files;
     - land keeps a commit pushed meanwhile;
     - the lease push is refused when the tip moved;
     - the host checkout is never touched.

     Prior art: the remote-base tests build an origin and a clone the same way.
  3. **The GitHub and Linear adapters, against stubbed GraphQL.** They map parent, sub-cards and blockers onto `Card`, return a spec's sub-cards in every state, and read one card by id. Prior art: the existing adapter tests stub `fetch` and assert queries, variables and mapping.
- Configuration tests cover the backlog and done defaults per board, `AUTOPILOT_LABEL`, and the startup refusal of missing states. The records schema tests cover the new ignored reasons.
- **Not unit-tested:** the real prompts' effect on an agent, and Sandcastle and harness wiring for the new roles beyond what the runner tests already cover.

## Out of Scope

- The dispatcher setting `autopilot` itself on every card it sees arrive in `Ready`. This is a planned follow-up; the human-set label ships first.
- Nested specs, which are refused as ignored cards.
- Specs on a repository that does not publish, which are refused as ignored cards.
- Bringing `main` into the integration branch before closing. A blocker outside the spec counts once it is `Done`, but its code is in the integration branch only if it was merged into `main` before the spec started.
- A pull request per sub-card, and squash-merging the spec.
- An agent that creates sub-cards (`/to-tickets` from the sandbox); agents still never touch the board.
- A spec page or spec panel on the dashboard.
- Integration from the cloud (E2B) sandbox, where the host cannot push (existing limitation).
- Moving a spec to `Blocked` when all its remaining sub-cards are `Blocked`; it stays in `In progress`.

## Further Notes

- **First thing to confirm:** that the relations are readable through the APIs, sub-issues and issue dependencies in GitHub's GraphQL API, and parent, children and `blocks` relations in Linear's. Everything else depends on it, so the first ticket should prove it against the real boards.
- On GitHub, a card moved back to `Ready` keeps its leftover `Driver` and is ignored until that value is cleared (existing behaviour). Resuming a `Blocked` sub-card therefore means clearing its `Driver` too; a spec has none to clear.
- `Done` stops being a state only humans set: the dispatcher sets it on an integrated sub-card (ADR 0009). The README's card cycle, its board sections and its description of the `spec` and `task` labels must be rewritten.
- A spec's reviewer and integrator receive only the spec's title and description, like every agent. The sub-cards' summaries are in their comments and in the integration branch history, not in the prompt.
