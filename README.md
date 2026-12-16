# baton

Move a kanban card, get a pull request.

baton is a dispatcher that hands kanban cards to coding agents. When a card enters a trigger state, it claims the card, runs an agent on it in a [Sandcastle](https://github.com/mattpocock/sandcastle) sandbox (Seatbelt on macOS, E2B in the cloud), then pushes the branch, opens the pull request and moves the card. Boards supported today: Linear and GitHub Projects v2.

![A card moved to Next is claimed by the dispatcher, built by an agent in a sandbox, published as a pull request by the host, then moved to In review](docs/assets/baton-flow.svg)

## How it works

1. A human labels a card `agent` (Linear) or `ready-for-agent` (GitHub) and moves it to `Next`.
2. The dispatcher moves it to `In progress` and starts a builder agent on a branch `agent/<card-key>`, forked from `origin/main`.
3. The agent implements the card and commits. It never sees a board or GitHub token.
4. On `done`, the host pushes the branch, opens the pull request and moves the card to `In review`. On `blocked` or a failure, the card goes to `Blocked` with the reason.

Moving the card out of `In progress` stops the agent. Nothing is ever rerun on its own: to retry a card, move it back to `Next`.

A card with sub-cards is a **spec**. Give a delegated spec the `autopilot` label and the dispatcher builds its sub-cards in dependency order on one integration branch, reviews the whole spec, and opens a single pull request. See [Specs and autopilot](docs/guide/specs-and-autopilot.md).

## Quick start

Requires Node.js 23.6 or later, on macOS for the local sandbox.

```bash
npm install
cp .env.example .env   # BOARD, LINEAR_* or GITHUB_*, REPO_PATH, MODEL_GATEWAY
npm start              # the dispatcher, with Claude Code as the agent
npm run dashboard      # in another terminal: runs and boards on http://127.0.0.1:4300
```

The settings you need first:

| Variable | Role |
|---|---|
| `BOARD` | `linear` (default) or `github` |
| `LINEAR_API_KEY`, `LINEAR_TEAM_KEY` | a Linear board |
| `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_PROJECT_NUMBER` | a GitHub Projects v2 board; the token also publishes pull requests whatever the board |
| `REPO_PATH` | a local checkout of the repository the agents work on |
| `MODEL_GATEWAY` | `anthropic`, `openrouter` or `litellm`, with its key |
| `DASHBOARD_URL` | optional: link each card comment to its run in the dashboard |

`.env.example` documents every variable. Board setup and tokens: [Boards](docs/guide/boards.md). Gateways and the `pi` harness: [Harnesses and model access](docs/guide/harnesses-and-model-access.md).

## Design principles

- **The board is pluggable.** The core only knows the `Board` interface; Linear and GitHub are adapters.
- **Pull, not push.** Each tick reads the current state of the board, so a restart or a missed poll heals on the next tick, with no database and no public URL.
- **Agents never touch the board.** The host claims, pushes, opens pull requests and comments; the agent only reports `{status, summary}`.
- **Never an automatic re-run.** A card left claimed with no live agent goes to `Blocked`.

Decisions are recorded in [`docs/adr/`](docs/adr/) and the vocabulary in [`CONTEXT.md`](CONTEXT.md).

## Documentation

- [Card lifecycle](docs/guide/card-lifecycle.md): states, runs, ignored cards, cancellation, slot order, rules.
- [Specs and autopilot](docs/guide/specs-and-autopilot.md): sub-cards, integration branch, closing a spec.
- [Boards](docs/guide/boards.md): GitHub Projects v2 and Linear.
- [Harnesses and model access](docs/guide/harnesses-and-model-access.md): `claude`, `pi`, gateways, sandboxes.
- [Agent skills](docs/guide/agent-skills.md): the skills and prompts each role gets.
- [Records and dashboard](docs/guide/records-and-dashboard.md): what is recorded, and the dashboard.
- [Development](docs/guide/development.md): workspace layout, tests, build.
- [Known limitations](docs/guide/known-limitations.md).

## Status

Experimental. The cloud sandbox is untested, only one dispatcher may watch a board, and every action shows up under the token owner's identity. See [Known limitations](docs/guide/known-limitations.md).

## Acknowledgements

The agents' skills are derived from Matt Pocock's [ask-matt](https://github.com/mattpocock) skills, adapted to be tracker-neutral (see [Agent skills](docs/guide/agent-skills.md)). Sandboxing is provided by [Sandcastle](https://github.com/mattpocock/sandcastle).
