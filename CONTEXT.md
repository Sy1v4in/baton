# kanban-agents

A dispatcher that hands kanban cards to sandboxed coding agents. The board is a pluggable adapter behind the `Board` interface; the agents never touch the board.

## Language

**Board**:
A kanban backend behind the `Board` interface (`states`, `listCards`, `moveCard`, `comment`). Linear today, GitHub Projects v2 as a second adapter.
_Avoid_: kanban, tableau (French), project — the board is the abstraction, not a specific product.

**Card**:
One work item on the board. On GitHub, only issues of the target repo qualify — draft items and pull requests are not cards.
_Avoid_: task, item.

**State**:
The column a card sits in (`Ready`, `In Progress`, `In Review`, `Blocked`, plus a terminal `Done` the dispatcher never moves). On GitHub Projects v2 this is the value of the project's Status single-select field, not the issue's open/closed state.
_Avoid_: status, colonne, column.

**Dispatcher**:
The pull-based reconciler: each tick reads the current state of watched cards, starts agents on `trigger` states, cancels agents whose card left its claim state, and moves cards on success/failure. Level-triggered, so a restart or missed poll heals on the next tick.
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
The project custom field naming the agent the card was handed to (`model@harness`, e.g. `sonnet@claude`). Set by the dispatcher at claim time, alongside the assignee; a card with a Driver value is owned and is never re-processed automatically. On Linear, which has no ownership field, the same value surfaces as the claim comment.
_Avoid_: owner, pilot, responsable (French).

**Stale claim**:
A card found in a claim state with no live agent behind it (dispatcher restart, failed board update). The dispatcher comments and moves it to `Blocked` — it never re-runs the agent. Only a human moving the card back to `Ready` re-dispatches it.
_Avoid_: orphan, requeue.
