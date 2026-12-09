# Spec: activity dashboard for the dispatcher and its runs

Status: accepted · ready-for-agent (grilled with the user, vocabulary in `CONTEXT.md`, decisions in [ADR 0006](../adr/0006-dashboard-reads-what-the-dispatcher-writes.md) and [ADR 0007](../adr/0007-one-dispatcher-per-board.md); UI chosen from a prototype on the `prototype/dashboard-ui` branch)

## Problem Statement

The operator cannot see what the dispatcher and its agents are doing. The dispatcher prints a few console lines and comments on a card only when a run ends; while an agent works, the card says nothing beyond "In progress", and there is no way to go from a card on the board to what its agent is doing or did. Nothing survives a restart: the dispatcher keeps its runs in memory, and the harness transcripts land in the operator's personal Claude Code and pi homes, mixed with their own sessions and never cleaned up.

The dispatcher is also silent about what it does not do. A card sitting in `Ready` without the label gate, with a leftover `Driver`, or owned by an assignee is filtered out inside the board adapter, so nobody can tell why it never starts. When nothing has started for an hour, the operator cannot tell a full set of slots from a failing base fetch, a network outage, or a dispatcher that is simply down.

## Solution

The dispatcher keeps **dispatcher records** on disk: one directory per **run** (its metadata, its live **timeline**, its **transcript**) and one **dispatcher status** per board, rewritten every tick. A separate, read-only **dashboard** process reads those files and serves a single-page app on `127.0.0.1` (ADR 0006). The dashboard therefore keeps working, and shows history, while the dispatcher is stopped, and it reports a dispatcher that stopped ticking.

Every run is reachable from its card. When it claims a card, the dispatcher posts a "Run started" comment with the run's id and, when a dashboard URL is configured, a link to the run's page. Every later comment about that run (outcome, stop, failure, publishing failure, stale claim) carries the same link, so the operator can follow an agent live from the board.

The home page is a control room: one panel per board with the dispatcher's liveness, slots and last poll failure, the verdict on every card in a trigger state (running, waiting with its reason, ignored grouped by the condition it misses), then the recent runs. A run page shows a header, a dense live timeline mixing dispatcher and agent events, and the full transcript in its own tab. A card page lists the card's runs.

## User Stories

### Following a run from the card

1. As an operator, I want the dispatcher to comment on a card as soon as it claims it, with the run's id, so that the card shows a run has started before the agent finishes.
2. As an operator, I want that comment to link to the run's page on the dashboard, so that I can follow the agent live from the board.
3. As an operator, I want every later comment about the run (outcome, stop, failure, publishing failure, stale claim) to carry the same link, so that each comment in the card's thread points to the run it is about.
4. As an operator, I want a card's second and later runs to get their own id and link, so that a re-dispatch or a chained rule never overwrites an earlier run.
5. As an operator, I want the run id to be readable (`<owner>/<repo>/<card-key>/<n>`), so that I can find and debug a run from a card without looking anything up.
6. As an operator, I want two cards with the same key in different repositories to get different run ids, so that a board gathering several repositories never mixes their runs.
7. As an operator running the dispatcher without a dashboard, I want no link posted, so that cards never carry dead links.
8. As a Linear user, I want a single "Run started" comment instead of the current claim comment plus a new one, so that the card's thread stays short.
9. As an operator, I want a run link to stay valid after the dispatcher restarts, so that a comment posted last week still opens its run.

### The run page

10. As an operator, I want a run page header with the card, its repository, the agent role, harness, model, sandbox target, start, end, duration, run outcome, branch, commits and pull request, so that I can judge a run at a glance.
11. As an operator, I want the run's timeline to update live while the agent works, so that I can see what it is doing right now.
12. As an operator, I want the timeline to mix dispatcher events (claim, cancellation, publishing, outcome, moves) and agent events (text, tool calls) in time order, so that I can tell what the agent did from what the dispatcher did around it.
13. As an operator, I want to filter the timeline to agent or dispatcher events, so that I can focus on one side.
14. As an operator, I want to show or hide the agent's raw output lines, so that I can debug a harness without the noise by default.
15. As an operator, I want to see which files the agent reads and edits, not only its shell commands, so that I can follow its work live.
16. As an operator, I want the full harness transcript available once the run is over, in its own tab, so that I can see tool results and reasoning without them flooding the timeline.
17. As an operator, I want a run whose dispatcher has stopped to be shown as presumed interrupted, so that the page never claims an agent is running when nobody is.

### Run outcomes and restarts

18. As an operator, I want every run to end with one run outcome (`done`, `blocked`, `failed`, `stopped`, `interrupted`), so that the history reads the same for every card.
19. As an operator, I want a run cancelled because its card moved, or by a graceful shutdown, to end as `stopped`, so that I can tell a cancellation from a failure.
20. As an operator, I want every run still open when the dispatcher starts to be closed as `interrupted`, so that a crash never leaves runs that look alive forever.
21. As an operator, I want a stale-claim comment to link to the interrupted run of that card, so that I can see what the dead run had done before the card went to `Blocked`.
22. As an operator, I want a card moved out of its claim state to stop its run with a message that names the state it went to and why the dispatcher no longer takes it, so that "a state the dispatcher does not watch" never misleads me about a card in `Ready` with a leftover `Driver`.

### The dispatcher's status

23. As an operator, I want one panel per board showing whether its dispatcher is alive, based on the age of its last tick, so that I notice a dispatcher that crashed or hangs.
24. As an operator, I want a dispatcher that has not ticked for more than two poll intervals to be flagged as stopped or stuck, so that silence is never mistaken for an idle board.
25. As an operator, I want to see the slots in use against the maximum, so that I know whether cards wait for capacity.
26. As an operator, I want to see the last poll failure, its message and how many polls failed in a row, so that I can tell a network outage from a bug.
27. As an operator, I want to see when the base fetch is failing, so that I know why no agent starts.
28. As an operator, I want the panel to name the machine and process behind a board, so that I know which dispatcher to look at.

### Cards the dispatcher does not take

29. As an operator, I want every card in a trigger state to carry a verdict (`running`, `waiting`, `ignored`), so that I can explain every card in `Ready`.
30. As an operator, I want a waiting card to say why it waits (no free slot, base fetch failing), so that I know whether to wait or act.
31. As an operator, I want an ignored card to name the condition it misses (no label gate, assignee present, `Driver` present, unwatched repository, sandbox target its harness does not support), so that I can fix the card instead of guessing.
32. As an operator, I want ignored cards grouped by reason with a count and folded by default, so that the team's regular work in `Ready` does not drown the rest.
33. As an operator, I want a card whose harness cannot run on its sandbox target to stay in `Ready` as ignored instead of being claimed and blocked, so that an impossible run never starts.
34. As a Linear user, I want ignored cards reported too, so that both boards explain themselves the same way.

### Navigating

35. As an operator, I want a recent-runs table on the home page (run, card, agent, outcome, start, duration, pull request), so that I can see what happened while I was away.
36. As an operator, I want a card page listing all the card's runs, newest first, with a link back to the board, so that I can see a card's whole history.
37. As an operator, I want each run, card and verdict to link to its page, so that I can move between them without typing ids.

### Safety and operation

38. As an operator, I want the dashboard to listen on `127.0.0.1` only, so that nobody on my network can read my runs.
39. As an operator, I want the dashboard to refuse requests whose `Host` header is not itself, so that a web page open in my browser cannot read it through DNS rebinding.
40. As an operator, I want the credentials the host injects into the sandbox to be replaced by `[redacted]` before anything is written to disk, so that a model key printed by the agent never lands in the records or on screen.
41. As an operator, I want the transcripts written into the run's directory instead of my personal Claude Code and pi homes, so that agent sessions stop mixing with mine.
42. As an operator, I want the records directory to be configurable and to default to a per-user data directory outside any repository, so that a `git clean` or a fresh clone never erases the history.
43. As an operator, I want a dispatcher to refuse to start on a board that another live process on this machine already watches, so that two dispatchers never fight over the same cards (ADR 0007).
44. As an operator, I want one command to start the dashboard and one to start the dispatcher, the dashboard and the UI dev server together, so that running everything stays simple.
45. As a developer, I want the dispatcher, the records contract and the dashboard in separate workspaces, so that the dispatcher does not install React and each TypeScript environment has its own config.
46. As a future team user, I want the records format and the dashboard reader to be the only things that change when the dashboard is hosted, so that sharing it later swaps storage instead of rewriting the dispatcher.

## Implementation Decisions

### Workspaces

- The repository becomes an npm workspace root with three packages: **dispatcher** (today's code, tests, prompts, skills and extensions, moved together so their package-relative paths keep working), **dispatcher-records** (the on-disk contract: schemas, writer, reader), and **dashboard** (the read-only server and the SPA).
- Moving today's code is the first, behaviour-free step: tests and typecheck green, `.env` still read from the repository root, README and ADR references updated.
- The dispatcher depends on dispatcher-records' writer; the dashboard depends on its reader. Neither touches the files directly.

### Identity

- A **card** gains its **repository** (`owner/repo`). The GitHub adapter reads it from the issue; the Linear adapter uses the configured repository, derived from the `REPO_PATH` checkout's origin remote at startup.
- A **run id** is `<owner>/<repo>/<card-key>/<n>`, where `<n>` is one more than the number of runs already recorded for that card. Counting is safe because a board has a single writer (ADR 0007).
- A **board id** is derived from configuration: `github:<owner>/projects/<number>` or `linear:<teamKey>`.

### Board contract

- `listCards` no longer drops non-dispatchable cards silently. For trigger states it also returns the **ignored cards** with the condition they miss: no label gate, assignee present, `Driver` present, or unwatched repository. Claim states keep returning only label-gated cards, as today.
- The dispatcher adds the dispatcher-level verdicts: `running`, `waiting` (no free slot, base fetch failing), and the ignored reason "sandbox target not supported by the rule's harness". That last check moves before the claim: such a card is no longer claimed and then blocked.
- The GitHub adapter already reads every item of the project each tick and computes the reasons client-side. The Linear adapter adds one query for trigger-state cards without the label.
- The cancel message for a card that left its claim state names the state it moved to and, when the board reports it as ignored, the reason. To know where a card went, the dispatcher passes the ids of its running cards to `listCards` (`running`), and the board returns the ones that no longer qualify wherever they are (`departed`): moved to a state the dispatcher does not watch, or stripped of the label gate in their claim state (then the message names the missing label gate). A card the board no longer finds is said to have left the states the dispatcher watches.

### Dispatcher records layout

- Root directory: `RECORDS_DIR`, defaulting to the user's data directory for kanban-agents (`~/.local/share/kanban-agents`).
- `runs/<owner>/<repo>/<card-key>/<n>/` holds the run metadata (rewritten on open and close), the timeline (one JSON event per line, append-only), the transcript (the harness session file, redacted) and the Sandcastle log file.
- `status/<board-id>.json` holds the dispatcher status for one board, rewritten every tick.
- Record shapes, trimmed from the prototype's mock data (the zod schemas in dispatcher-records are the reference):

```ts
type RunOutcome = "done" | "blocked" | "failed" | "stopped" | "interrupted";

type RunRecord = {
  id: string; repository: string; cardKey: string; cardTitle: string; cardUrl?: string;
  boardId: string; n: number; role: string; harness: string; model: string; target: "local" | "cloud";
  startedAt: string; endedAt?: string; outcome?: RunOutcome;
  branch: string; commits: string[]; pullRequestUrl?: string; summary?: string;
};

type TimelineEvent = {
  at: string; source: "dispatcher" | "agent";
  kind: "claim" | "comment" | "move" | "cancel" | "publish" | "outcome" | "text" | "tool" | "raw";
  text: string; tool?: string;
};

type DispatcherStatus = {
  boardId: string; repositories: string[]; host: string; pid: number;
  lastTickAt: string; pollIntervalMs: number; slots: { used: number; max: number };
  baseFetch: "ok" | "failed"; lastPollFailure?: { message: string; count: number; at: string };
  verdicts: { repository: string; cardKey: string; title: string;
              verdict: "running" | "waiting" | "ignored"; reason?: string; runId?: string }[];
};
```

### Writer (dispatcher side)

- Built with the records directory and the exact secret values to redact: the gateway credential, and, per run, every credential the harness injects into the sandbox (in its env or in staged config files, the per-run IAP bearer included), which the harness declares. The rest of the sandbox env (paths, model aliases, base URLs) is not secret and stays readable. Every timeline line and the transcript are redacted by exact substring replacement before they are written.
- Opens a run at claim time and returns a handle to append timeline events, attach the transcript and close the run with its outcome, branch, commits, pull request and summary.
- Writes the dispatcher status for a board each tick, including after a failed poll (the failure message and the consecutive count).
- At startup, closes every open run as `interrupted`, and refuses a board whose status is fresh (younger than two poll intervals) and was written by another live process on this host.

### Reader (dashboard side)

- Lists runs (all, per card), reads a run (metadata and timeline), reads its transcript, follows a run's timeline from an offset as new lines arrive, and reads every dispatcher status.

### Dispatcher

- Opens the run when it claims a card, posts the "Run started" comment (run id, driver, sandbox target, and the link when `DASHBOARD_URL` is set), and appends its own events (claim, comment, cancellation, publishing success or failure, outcome, move) to the timeline.
- Closes the run with the matching outcome on every path it already distinguishes: `done`, `blocked`, `failed` (agent crash or publishing failure), `stopped` (aborted signal).
- A stale claim closes nothing new (the startup sweep already closed the run as `interrupted`) and its comment links to the card's latest run.
- The Linear adapter's claim step stops posting its own comment; the "Run started" comment replaces it.
- Every comment about a run ends with its link when `DASHBOARD_URL` is set.

### Runner and harnesses

- The agent job carries the run's sink. The runner switches Sandcastle to file logging inside the run directory and forwards `onAgentStreamEvent` to the timeline: `text` and `toolCall` as agent events, `raw` lines as `raw` events.
- Sandcastle's typed tool calls only cover `Bash`, `WebSearch`, `WebFetch` and `Agent`. Each harness gains a parser that turns its raw lines into tool events (reads, edits, writes, searches), behind the harness seam (ADR 0003). This is a separate step; until then, the timeline shows the typed events plus the raw lines.
- Each harness points its host-side session directory (`hostProjectsDir` for Claude Code, `hostSessionsDir` for pi) at the run directory, so the transcript lands there. The writer redacts it when the run closes.

### Dashboard server

- A Node process with no framework, bound to `127.0.0.1` on `DASHBOARD_PORT` (default 4300). Every request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` is refused.
- Serves the built SPA (falling back to it for client-side routes), a JSON API and Server-Sent Events:
  - `GET /api/boards`: every dispatcher status with its derived liveness (stale after two poll intervals) and its verdicts, ignored cards grouped by reason with counts.
  - `GET /api/runs` (optionally by repository and card key): run summaries, newest first.
  - `GET /api/runs/<run id>`: metadata, timeline, and the derived "presumed interrupted" flag for an open run whose board status is stale.
  - `GET /api/runs/<run id>/transcript`: the transcript.
  - `GET /api/runs/<run id>/events` (SSE): new timeline events and the run's closure.
  - `GET /api/boards/events` (SSE): each new dispatcher status.
- Every derivation (liveness, grouping, presumed interrupted) lives in the server; the SPA only renders.

### SPA

- React 19, Tailwind v4, shadcn/ui components added through its CLI, plain `fetch` and `EventSource`, a light router for three routes: `/`, `/cards/<owner>/<repo>/<card-key>`, `/runs/<run id>`.
- Layout from prototype variant A, "Control room": per-board status panels with running / waiting / ignored columns (ignored grouped by reason, folded), then the recent-runs table. The run page has a header grid, then a dense terminal-like timeline (one line per event, agent/dispatcher filters, raw toggle), with the transcript in its own tab. The card page shows the card's runs as a table. The prototype's code is a reference, not a base: it was written without tests or error handling.

### Configuration and scripts

- `RECORDS_DIR` (default per-user data directory), `DASHBOARD_URL` (opt-in run links on cards), `DASHBOARD_PORT` (default 4300).
- `npm start` keeps starting the dispatcher; `npm run dashboard` builds the SPA and starts the reader; `npm run dev` starts the dispatcher, the reader and the Vite dev server (proxying the API) together.

## Testing Decisions

- A good test drives a module through its public entry point and checks what an outsider can observe: records read back through the reader, HTTP responses and SSE messages, comments and moves on the board. It never inspects private state or the layout of files on disk.
- **Dispatcher to dispatcher records** (main seam). Drive the `Dispatcher` with the in-memory board and the controlled agent runner already used in the dispatcher tests, plus the real writer on a temporary directory. Assert by reading back with the reader and by checking the board's comments. This covers run opening and closing with all five outcomes, timeline events from the dispatcher and from a runner that emits agent events, the startup sweep to `interrupted`, the board guard, dispatcher status and verdicts (including poll failures and base fetch failures), run links in every comment with and without `DASHBOARD_URL`, redaction of injected secrets, and the `<n>` counter across runs of one card.
- **Dashboard API over a records directory** (the one new seam). Seed a temporary directory with the writer, start the server on a free port, call the API and subscribe to SSE. This covers listings and details, liveness and presumed-interrupted derivation, grouping of ignored cards, live timeline delivery, loopback binding and refusal of a foreign `Host`.
- **Board adapters** (existing seam, `fetch` mocked at the boundary, as in the GitHub and Linear adapter tests): ignored cards and their reasons, the card's repository, the Linear claim step no longer commenting.
- **Runner** (existing seam, injectable `runAgent`, as in the runner tests): the stream events reach the run's sink, file logging and the host session directory point into the run directory.
- **Harness raw-line parsers** (existing harness test files): pure functions fed with sample Claude Code and pi lines.
- **SPA**: no automated tests at first, only typecheck and build. It holds no business logic.

## Out of Scope

- Hosting the dashboard for the team, shared storage, authentication and retention (the target is recorded in ADR 0006 and ADR 0007, but not built here).
- A dispatcher watching several boards, and the order of cards across boards when slots are scarce.
- Dispatching one board to several repositories (mapping a Linear card to its repository, several checkouts). The records and views already support it; the adapters still watch one repository.
- Several dispatchers on one board, and any decentralised claim protocol (ADR 0007).
- A per-repository filter or grouping in the views.
- Widening Sandcastle's typed tool calls upstream.
- Automatic cleanup of old run directories.
- The race where a finishing run publishes and moves a card a human just moved (tracked as a separate bug).

## Further Notes

- **Behaviour changes on the board:** GitHub cards gain a "Run started" comment per run. Linear's claim comment is replaced by the same comment. A card whose harness cannot run on its sandbox target now stays in `Ready` as ignored instead of being claimed and blocked. The cancel message names the real reason.
- **Links posted today stay `localhost` links.** When the dashboard is hosted, the base changes and old links break, but the path (`/runs/<run id>`) stays the same, so an old run is found by changing the host.
- **Uncertain, to check while implementing:** whether the agent process inside the local sandbox dies with the dispatcher (it cannot publish either way, since publishing runs on the host); the exact event coverage of Sandcastle's pi parser beyond the four typed tools; whether Linear offers any conditional update (only relevant to ADR 0007's rejected alternative).
- **Separate bugs found while grilling:** the `finishing` race above, and the misleading "a state the dispatcher does not watch" message (fixed here by user story 22, but worth its own regression test).
- **Prototype:** branch `prototype/dashboard-ui`, variant A. Link it from the UI ticket.
