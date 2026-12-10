# baton

A dispatcher that hands kanban cards to sandboxed coding agents. The board is a pluggable adapter behind the `Board` interface; the agents never touch the board.

## Language

**Board**:
A kanban backend behind the `Board` interface (`states`, `listCards`, `moveCard`, `comment`). Linear today, GitHub Projects v2 as a second adapter. One board gathers cards from one or more repositories.
_Avoid_: kanban, tableau (French), project — the board is the abstraction, not a specific product; say multi-board, not multi-project.

**Card**:
One work item on the board, targeting one repository; its key is unique only within that repository. On GitHub, only issues of the target repo qualify today — draft items and pull requests are not cards.
_Avoid_: task, item.

**State**:
The column a card sits in (`Ready`, `In Progress`, `In Review`, `Blocked`, plus a terminal `Done` the dispatcher never moves). On GitHub Projects v2 this is the value of the project's Status single-select field, not the issue's open/closed state.
_Avoid_: status, colonne, column.

**Dispatcher**:
The pull-based reconciler: each tick reads the current state of watched cards, starts agents on `trigger` states, cancels agents whose card left its claim state, and moves cards on success/failure. Level-triggered, so a restart or missed poll heals on the next tick. A dispatcher watches one or more boards; a board is watched by at most one dispatcher.
_Avoid_: worker, service.

**Rule**:
The mapping `trigger → claim → success/failure` for one agent role (e.g. builder: `Ready` → `In Progress` → `In Review`/`Blocked`). Rules can chain, and ambiguous configurations are rejected at startup.

**Agent role**:
The named persona behind a rule (`builder`, later a `reviewer`). The agent runs in a sandbox, receives only the card's title and description, and reports a structured `{status, summary}` — it never sees board or GitHub credentials.
_Avoid_: worker.

**Label gate**:
The issue label a card must carry for the dispatcher to touch it (`agent` on Linear, `ready-for-agent` on GitHub). Cards without it are the team's regular work and stay untouched.

**Dispatch predicate**:
The conditions that make a card eligible for dispatch (GitHub): it sits in `Ready`, carries the label gate, and has neither an **assignee** nor a **Driver** value. The claim gives it both, so a dispatched card no longer matches the predicate.
_Avoid_: eligibility, triage.

**Assignee**:
The GitHub issue assignee set by the dispatcher at claim time — the token owner, so claimed work reads as assigned to a real person. Part of the dispatch predicate and one of the two ownership markers.

**Driver**:
The project custom field naming the agent the card was handed to (`model@harness`, e.g. `sonnet@claude`). Set by the dispatcher at claim time, alongside the assignee; a card with a Driver value is owned and is never re-processed automatically. On Linear, which has no ownership field, the same value surfaces in the "Run started" comment the dispatcher posts on every board at claim time.
_Avoid_: owner, pilot, responsable (French).

**Ignored card**:
A card in a trigger state that fails the dispatch predicate; the dispatcher names the condition it misses (label gate, assignee, Driver, unwatched repository, unsupported sandbox target).
_Avoid_: skipped, filtered, rejected.

**Stale claim**:
A card found in a claim state with no live agent behind it (dispatcher restart, failed board update). The dispatcher comments and moves it to `Blocked` — it never re-runs the agent. Only a human moving the card back to `Ready` re-dispatches it.
_Avoid_: orphan, requeue.

**Run**:
One agent execution on one card under one rule, from the claim to its run outcome. A card accumulates runs over time: a re-dispatch or a chained rule starts a new one.
_Avoid_: session (the harness transcript, only part of a run), job, execution.

**Run outcome**:
How a run ended: `done` (work published), `blocked` (the agent reports it cannot proceed), `failed` (the agent crashed or publishing failed), `stopped` (cancelled by a card move or a graceful shutdown), or `interrupted` (the dispatcher died under it; recorded at the next start).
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
