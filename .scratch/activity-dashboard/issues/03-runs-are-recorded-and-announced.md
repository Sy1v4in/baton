# 03: Every run is recorded and announced on its card

**What to build:** When the dispatcher claims a card, it opens a **run** in the dispatcher records, identified as `<owner>/<repo>/<card-key>/<n>` (`n` counts the card's recorded runs), and posts a "Run started" comment with the run id, the driver and the sandbox target. While the run lives, the dispatcher appends its own events to the run's **timeline** (claim, comment, cancellation, publishing success or failure, outcome, move), and it closes the run with its **run outcome**: `done`, `blocked`, `failed` (agent crash or publishing failure) or `stopped` (card moved, graceful shutdown), with branch, commits, pull request and summary. When `DASHBOARD_URL` is set, the "Run started" comment and every later comment about the run end with a link to `/runs/<run id>`. On Linear, the claim step stops posting its own comment: "Run started" replaces it.

This introduces the `dispatcher-records` package: the record schemas, the writer the dispatcher uses and the reader the dashboard will use, over `RECORDS_DIR` (default: the user's data directory for kanban-agents). Spec: `docs/specs/activity-dashboard.md` ("Identity", "Dispatcher records layout", "Writer", "Reader", "Dispatcher"); record shapes there come from the prototype.

**Blocked by:** 02

**Status:** done (merged into `feat/activity-dashboard`)

- [x] A claimed card gets a run whose metadata and timeline the reader returns, with id `<owner>/<repo>/<card-key>/<n>`
- [x] A second run of the same card gets `n + 1`; cards with the same key in two repositories never share a run
- [x] Each of `done`, `blocked`, `failed` (crash and publishing failure) and `stopped` closes the run with that outcome and the matching details
- [x] The dispatcher's events appear on the timeline in order
- [x] A "Run started" comment is posted at claim on both boards; Linear no longer posts the old claim comment
- [x] With `DASHBOARD_URL` set, "Run started" and every outcome, stop, failure and publishing-failure comment end with the run link; without it, no link is posted
- [x] A failure to write the records or to post "Run started" is logged and never loses the run (same rule as the claim markers)
- [x] Tests drive the dispatcher with the in-memory board, the controlled runner and the real writer on a temporary directory, and assert through the reader and the board's comments
