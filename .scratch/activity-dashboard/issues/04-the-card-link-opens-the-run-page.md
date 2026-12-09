# 04: The card's link opens the run's page

**What to build:** Clicking the run link on a card opens the run's page in the dashboard. The `dashboard` package is a separate, read-only process (ADR 0006) that serves the SPA and a JSON API from the dispatcher records, bound to `127.0.0.1` on `DASHBOARD_PORT` (default 4300), and refusing any request whose `Host` header is not itself. The run page follows prototype variant A ("Control room"): a header grid (card, repository, role, harness, model, sandbox target, start, end, duration, run outcome, branch, commits, pull request, summary), then a dense terminal-like timeline, one line per event. This ticket shows what is recorded at load time; live updates come later. `npm run dashboard` builds the SPA and starts the server; `npm run dev` starts the dispatcher, the server and the Vite dev server (proxying the API) together.

Stack: React 19, Tailwind v4, shadcn/ui components added through its CLI, plain `fetch`, a light router for `/`, `/cards/<owner>/<repo>/<card-key>` and `/runs/<run id>` (the server falls back to the SPA for these). Every derivation lives in the server; the SPA only renders. Prototype for reference only (no tests, no error handling): branch `prototype/dashboard-ui`, variant A. Spec: "Dashboard server", "SPA", "Configuration and scripts".

**Blocked by:** 03

**Status:** done (merged into `feat/activity-dashboard`)

- [x] `GET /api/runs/<run id>` returns the run's metadata and timeline; an unknown id returns 404
- [x] `/runs/<run id>` renders the header and the timeline of a recorded run
- [x] The server listens on `127.0.0.1` only and refuses a foreign `Host` header
- [x] The dashboard keeps serving recorded runs while the dispatcher is stopped
- [x] `npm run dashboard` and `npm run dev` work from the repository root
- [x] API tests seed a temporary records directory with the writer, start the server on a free port and assert on the HTTP responses
- [x] The SPA typechecks and builds
