# Boards

The core only knows the `Board` interface (`packages/dispatcher/src/board.ts`): `states`, `listCards`, `moveCard`, `comment`. Each kanban is an adapter behind it:

| Board | Adapter |
|---|---|
| Linear | `packages/dispatcher/src/boards/linear.ts` |
| GitHub Projects v2 | `packages/dispatcher/src/boards/github.ts` |
| In memory (tests, and a seed for an internal kanban) | `packages/dispatcher/src/boards/memory.ts` |

`BOARD=linear|github` selects the adapter at startup from `BOARD_MODULES` (`packages/dispatcher/src/boards/index.ts`). Each module reads its own variables, its default states and label, says where its cards land and how a pull request cites them.

A dispatcher watches its board alone: a second dispatcher on the same machine refuses to start on a board whose status is fresh (ADR 0007, see [Records and dashboard](records-and-dashboard.md#dispatcher-status)).

## GitHub Projects v2

- **Card** = an issue of the repository; draft items and pull requests are never dispatched. The state is the value of the project's **Status** field — not the issue's open/closed state.
- **State names**: the actual options of the Status field, case-sensitive (`Backlog`, `Ready`, `Next`, `In progress`, `In review`, `Blocked`, `Done`). `states()` reads them at startup and validates the rules.
- **Guard**: the `ready-for-agent` label (GitHub default) + a card in `Next` with no assignee and no `Driver` + no open blocker (a card that blocks it, through GitHub issue dependencies, must be `Done`). The `Done` state (which a blocker must reach) and `Ready` (the only state autopilot promotes a sub-card from) are part of the board's defaults and their presence is checked at startup.
- **Claim**: `In progress`, assignee = the token's owner, `Driver` = `model@harness` (a text field of the project, its name configurable with `GITHUB_DRIVER_FIELD`).
- **Success**: the host pushes `agent/<number>` to `origin` and opens the pull request ("Part of #N", never `Closes`), then moves the card to `In review`. Publishing failure: 3 attempts with backoff, then `Blocked`.
- **One prompt per role**: the builder follows `/implement` on every card it takes, whatever its labels: the former `spec` and `task` labels no longer change anything.
- **One process per repository.**

### Token

| Board owner | Token |
|---|---|
| User account | **classic PAT** with scopes `project` (Projects v2 read/write) and `repo` (issues, pull requests, push). Fine-grained PATs cannot access user-owned projects (a documented GitHub gap). |
| Organization | fine-grained PAT with *Projects* (read/write) + *Issues* and *Pull requests* (read/write) |

Variables: `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_PROJECT_NUMBER`, `GITHUB_DRIVER_FIELD` (see `.env.example`).

## Linear

- **Card** = an issue of the team `LINEAR_TEAM_KEY`; the state is its workflow state, ordered by `position`.
- **Guard**: the `agent` label (Linear default).
- **Repository**: Linear issues do not name a repository, so each card carries the repository (`owner/repo`) read from `REPO_PATH`'s `origin` remote (SSH or HTTPS URL). The dispatcher refuses to start if that remote is missing or cannot be read that way.
- **Publishing**: a Linear card opens its pull request when `REPO_PATH` is on github.com and `GITHUB_TOKEN` is set (ADR 0008); the pull request cites the card as "Part of MEN-123".

Variables: `LINEAR_API_KEY`, `LINEAR_TEAM_KEY`.

## Common settings

| Variable | Default | Role |
|---|---|---|
| `AGENT_LABEL` | `agent` (Linear), `ready-for-agent` (GitHub) | only cards carrying it are handed to agents |
| `CLOUD_LABEL` | `agent:cloud` | cards also carrying it run in the cloud sandbox (E2B) |
| `AUTOPILOT_LABEL` | `autopilot` | lets a spec chain its sub-cards ([Specs and autopilot](specs-and-autopilot.md)) |
| `POLL_INTERVAL_SECONDS` | `30` | time between two ticks |
| `MAX_CONCURRENT` | `2` | simultaneous runs |

## Adding a board

An adapter implementing `Board`, a module that reads its variables and defaults, and an entry in `BOARD_MODULES`.
