# Records and dashboard

The dispatcher writes what it does to disk; the dashboard reads those files and nothing else (ADR 0006). Only the `packages/dispatcher-records/` package (schemas, writer, reader) knows their format. A failure to write the records is logged and never loses the run.

## Dispatcher records

Records live under `RECORDS_DIR` (default `$XDG_DATA_HOME/baton`, otherwise `~/.local/share/baton`): outside any repository, so that a `git clean` or a fresh clone does not erase the history.

Each run has its directory `runs/<owner>/<repo>/<card-key>/<n>/` holding:

- its **metadata** (`run.json`);
- its **timeline**:
  - dispatcher side: claim, comments, cancellation, publishing, outcome, moves;
  - agent side: its text, its tool calls and its raw lines, streamed live by Sandcastle. Sandcastle only types `Bash`, `WebSearch`, `WebFetch` and `Agent`, so each harness also reads its own raw lines to find file reads, edits, writes and searches, recorded as tool calls right after their raw line;
- the **runner log** (`runner.log`, written by Sandcastle);
- its **transcript** (`transcript/`, the harness's session file): each harness points its host-side session storage there (`hostProjectsDir` for Claude Code, `hostSessionsDir` for pi), so nothing new lands in `~/.claude/projects` or `~/.pi/agent/sessions`.

### Redaction

Before writing a timeline line, the writer replaces with `[redacted]` the exact values the host injects into the sandbox: the gateway credential and every credential the run's harness injects (in the environment or in its config files, the run's IAP bearer included), which the harness declares (`prepared.secrets`). The rest of the sandbox environment (paths, model aliases, base URL) is not secret and stays readable.

The runner log and the transcript, written by Sandcastle during the run, are redacted the same way when the run closes, before its outcome is written; a file that cannot be redacted is deleted rather than left in clear. The transcript is served only once the run is closed.

A run that the startup closes as `interrupted` is redacted only of the secrets known at startup: those the run had added (IAP bearer) are lost with the process that ran it. Its `run.json` says so (`redactedWithRunSecrets: false`, `true` for a run closed by its dispatcher) and the dashboard then refuses to serve its transcript (409, with the reason, shown in the tab).

## Dispatcher status

On every poll, failed polls included, the dispatcher also rewrites the board's **dispatcher status** in `status/<board id>.json`:

- repositories, machine and pid, time of the last tick, poll interval;
- slots taken out of the maximum, base fetch state;
- last poll failure (message and number of consecutive failures, cleared on the first successful poll);
- the verdict of each card: `running` (with its run), `waiting` (`no free slot`, `base fetch failing`) or `ignored` (with the condition it lacks).

The board id is `github:<owner>/projects/<number>` or `linear:<team key>`.

### One dispatcher per board

At startup, before any call to the board or the remote, a dispatcher refuses a board whose status is less than two poll intervals old and was written by another live process on the same machine (ADR 0007): stop the other dispatcher, or wait for its status to age.

Once the board is taken, and before its first tick, it closes as `interrupted` every run of that board still open in the records, whatever its card's current state, with a timeline event saying so: no agent outlives its dispatcher, and only that dispatcher could publish its work. Runs of other boards are left to their dispatcher.

## Links from the board

`DASHBOARD_URL` (optional, e.g. `http://localhost:4300`) enables links: "Run started" and every later comment about the run (outcome, stop, failure, publishing failure) end with a link to `<DASHBOARD_URL>/runs/<run id>`. The comment of a stale claim, which closes no run (startup already closed it as `interrupted`), points to the card's latest run. Without it, no link is posted, so that a card never carries a dead link.

## Dashboard

The dashboard (`packages/dashboard/`) is a separate, read-only process serving a SPA and a JSON API from the dispatcher records alone: it keeps showing recorded runs while the dispatcher is stopped. It listens only on `127.0.0.1`, on `DASHBOARD_PORT` (default 4300), and rejects any request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` (protection against DNS rebinding). It reads the same `RECORDS_DIR` as the dispatcher, from the root `.env`.

```bash
npm run dashboard   # builds the SPA then starts the server: http://127.0.0.1:4300
npm run dev         # dispatcher + dashboard server + Vite server (http://127.0.0.1:4301, which proxies /api to the server)
```

For card links to open the dashboard, `DASHBOARD_URL` must target the same port (`http://localhost:4300`). Under `npm run dev`, the SPA on port 4300 is served only after an `npm run build`; otherwise open port 4301. In `npm run dev`, a dispatcher that stops (missing configuration, for instance) leaves the other two processes running.

### Home page

One panel per board, updated live (`GET /api/boards/events`):

- dispatcher liveness ("stopped or stuck" after two poll intervals without a tick), machine and pid, slots, last poll failure and failing base fetch;
- the **Running** column (each card leads to its run), **Waiting** (with the reason) and **Ignored** (one folded group per reason, with its card count, unfolding to the cards and their page).

It ends with the table of recent runs (run, card, agent, outcome, start, duration, pull request).

### Run page

`/runs/<run id>` is the page the link posted on the card targets: a header (card, repository, role, harness, model, sandbox, start, end, duration, outcome, branch, commits, pull request, summary) then two tabs.

- **Timeline.** While the run is open, the page follows it live (Server-Sent Events, `GET /api/runs/<run id>/events`, about half a second behind the file): new events are appended, and the header takes the outcome when the run closes; a lost connection resumes where it stopped. The timeline filters by source (agent, dispatcher); the agent's raw lines are shown only on demand.
- **Transcript.** The harness's session file, line by line, once the run has ended (`GET /api/runs/<run id>/transcript`), with the tool results and reasoning that are not on the timeline. Before that, the tab says the run is in progress; for a run without a transcript (agent stopped before its session was captured), it says there is none.

A run still open whose board had no fresh status when the page loaded is shown as "presumed interrupted": no one runs it any more; when the dispatcher restarts, it becomes `interrupted`.

### Card page

`/cards/<owner>/<repo>/<card-key>` lists all of the card's runs, newest first, with a link to the board.

Every run and every card leads to its page. A run whose files are unreadable is logged and left out of the lists; its own page answers with an error.
