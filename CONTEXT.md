# baton

A dispatcher that hands kanban cards to sandboxed coding agents. The board is a pluggable adapter behind the `Board` interface; the agents never touch the board.

## Language

**Board**:
A kanban backend behind the `Board` interface (`states`, `listCards`, `moveCard`, `comment`). Linear today, GitHub Projects v2 as a second adapter. One board gathers cards from one or more repositories.
_Avoid_: kanban, tableau (French), project — the board is the abstraction, not a specific product; say multi-board, not multi-project.

**Card**:
One work item on the board, targeting one repository; its key is unique only within that repository. On GitHub, only issues of the target repo qualify today — draft items and pull requests are not cards.
_Avoid_: task, item.

**Spec**:
A card that has sub-cards. Being a spec is structural, never declared by a label: a spec is planned work, and it is never built as a single unit. Only a delegated spec is claimed, moved or closed by the dispatcher.
_Avoid_: epic, parent issue, spec card.

**Sub-card**:
A card that belongs to a spec — one tracer-bullet slice of it. Its spec's autopilot, read when the sub-card is claimed, decides how it lands: under autopilot it is done once integrated and only its spec gets a pull request; without it, it is built like a card with neither a parent nor sub-cards, from the base branch to its own pull request.
_Avoid_: task, ticket, sub-issue (the GitHub and Linear name for the same link).

**Autopilot**:
What lets the dispatcher chain a delegated spec's sub-cards, marked by a label on the spec: while the spec sits in its claim state and carries it, every delegated sub-card that waits in its backlog state and has no open blocker is moved to `Ready`, and each sub-card claimed meanwhile is integrated rather than published. Without it, each sub-card starts only when a human switches it on, and goes up as its own pull request.
_Avoid_: auto mode, chaining mode.

**Integrator**:
The agent role that lands a branch on a base and keeps it green: it resolves conflicts, builds and runs the checks. It integrates a sub-card only when the rebase onto its integration branch conflicts, and closes a spec whose integration branch still holds undelivered work, after its reviewer, by rebasing that branch onto the base branch: it is the last to touch the branch before the pull request.
_Avoid_: merger, PR agent.

**Blocker**:
A card that must be `Done` before another card can start, linked by the board's native "blocked by" relation. A card in a trigger state with an open blocker is an ignored card and waits there; a blocker may sit outside the card's spec.
_Avoid_: dependency, prerequisite.

**Integration branch**:
The linear branch, kept on the repository's remote, that a spec's sub-cards are built from and rebased onto, without review, until the whole spec goes up as one pull request. People may push to it too; their work is kept. Once every sub-card is `Done`, the spec goes up as that pull request only while the branch holds commits the base branch does not; with nothing left to deliver, the spec moves straight to `Done`.
_Avoid_: feature branch, spec branch.

**Integrated**:
A sub-card claimed under its spec's autopilot whose work is rebased onto its spec's integration branch. Integration moves it to `Done`, which is what unblocks the sub-cards it blocks.

**State**:
The column a card sits in (`Backlog`, the only one autopilot promotes from, `Ready`, `In Progress`, `In Review`, `Blocked`, plus a terminal `Done`, which the dispatcher reaches only for an integrated sub-card, or for a spec whose sub-cards are all `Done` with nothing left to deliver). On GitHub Projects v2 this is the value of the project's Status single-select field, not the issue's open/closed state.
_Avoid_: status, colonne, column.

**Dispatcher**:
The pull-based reconciler: each tick reads the current state of watched cards, starts agents on `trigger` states, cancels agents whose card, or whose card's spec, left its claim state, and moves cards on success/failure. Level-triggered, so a restart or missed poll heals on the next tick. A dispatcher watches one or more boards; a board is watched by at most one dispatcher.
_Avoid_: worker, service.

**Rule**:
The mapping `trigger → claim → success/failure` for one agent role (e.g. builder: `Ready` → `In Progress` → `In Review`/`Blocked`). Rules can chain, and ambiguous configurations are rejected at startup.

**Agent role**:
The named persona a run is for: `builder` behind a rule, `reviewer` and `integrator` chained by the dispatcher itself to integrate a sub-card or close a spec. The agent runs in a sandbox, receives only the card's title and description, and reports a structured `{status, summary}` — it never sees board or GitHub credentials.
_Avoid_: worker.

**Delegated**:
A card the team handed to agents. The dispatcher touches only delegated cards: the others are the team's regular work and stay untouched, and a spec that is not delegated is invisible to it, whatever its sub-cards. The team delegates a card by giving it the board's delegation label (`AGENT_LABEL`: `agent` on Linear, `ready-for-agent` on GitHub), which only the board adapters read.
_Avoid_: claimable (that is the dispatch predicate), agent card, label gate (the label is only how a board marks the card).

**Dispatch predicate**:
The conditions that make a card eligible for dispatch (GitHub): it sits in `Ready`, is delegated, and has neither an **assignee** nor a **Driver** value. The claim gives it both, so a dispatched card no longer matches the predicate.
_Avoid_: eligibility, triage.

**Assignee**:
The GitHub issue assignee set by the dispatcher at claim time — the token owner, so claimed work reads as assigned to a real person. Part of the dispatch predicate and one of the two ownership markers.

**Driver**:
The project custom field naming the agent the card was handed to (`model@harness`, e.g. `sonnet@claude`). Set by the dispatcher at claim time, alongside the assignee; a card with a Driver value is owned and is never re-processed automatically. On Linear, which has no ownership field, the same value surfaces in the "Run started" comment the dispatcher posts on every board at claim time. A spec never gets one: no agent is handed a spec.
_Avoid_: owner, pilot, responsable (French).

**Ignored card**:
A card in a trigger state that fails the dispatch predicate; the dispatcher names the condition it misses (not delegated, assignee, Driver, unwatched repository, unsupported sandbox target).
_Avoid_: skipped, filtered, rejected.

**Stale claim**:
A card found in a claim state with no live agent behind it (dispatcher restart, failed board update). The dispatcher comments and moves it to `Blocked` — it never re-runs the agent. Only a human moving the card back to `Ready` re-dispatches it. A spec in a claim state is never a stale claim: it stays live while any of its sub-cards is not `Done`.
_Avoid_: orphan, requeue.

**Run**:
One agent execution on one card for one agent role, from its start to its run outcome. A card accumulates runs over time: a re-dispatch or a chained rule starts a new one, and so does an integration, without moving the card. A spec runs no builder: its activity is the runs of its sub-cards, then the reviewer and integrator runs that close it.
_Avoid_: session (the harness transcript, only part of a run), job, execution.

**Run outcome**:
How a run ended: `done` (work published), `blocked` (the agent reports it cannot proceed), `failed` (the agent crashed or publishing failed), `stopped` (cancelled by a move of its card or of its card's spec, or by a graceful shutdown), or `interrupted` (the dispatcher died under it; recorded at the next start).
_Avoid_: result, status (the agent's own `{status, summary}` report is only one input).

**Repository**:
The codebase a card's work lands in: runs work, push their branch and open their pull request there. One board can gather cards from several repositories.
_Avoid_: project, projet (French) — taken by the board and by Linear/GitHub projects.

**Timeline**:
The timestamped sequence of a run's events, from the dispatcher (claim, cancellation, publishing, outcome) and from the agent (text, tool calls).
_Avoid_: log, history, activity.

**Transcript**:
The harness's own session file for one run, kept as is once the run is over.
_Avoid_: session, log.

**Dispatcher status**:
What the dispatcher sees at its latest tick: liveness, free slots, the verdict on each card in a trigger state, the last poll failure. Replaced every tick, never accumulated.
_Avoid_: activity, state (taken by State, the column).

## Conventions

**Id**:
Every identifier is a branded type, never a raw `string`: `RunId`, `BoardId`, `Repository` and `CardKey` in `dispatcher-records` (zod's `.brand()`), `CardId` on the board side. A brand is only built where the id is constructed — `runIdOf`, the environment formats in the board adapters — and inputs stay `string` until validated (`readRun`, `runIdOfParams`, `RunFilter`).
_Avoid_: typing an id as `string`.
