# Card lifecycle

How the dispatcher claims a card, follows it and hands it back. Terms (card, spec, sub-card, state, rule…) are defined in [`CONTEXT.md`](../../CONTEXT.md). Specs, sub-cards and autopilot have their own page: [Specs and autopilot](specs-and-autopilot.md).

## Principles

- **Pull, not push.** The dispatcher reads the current state of the cards on every tick (level-triggered). A restart or a missed poll heals on the next tick, with no database and no public URL. A webhook may be added later as a mere wake-up signal.
- **Agents never touch the board.** They receive the card's title and description and report a structured result, `{status, summary}`. No board token and no GitHub token reach the sandbox: the host pushes the branch and opens the pull request (`packages/dispatcher/src/publisher.ts`) after a `done` report (ADR 0001). Publishing follows the host of `REPO_PATH`'s `origin` remote, not the board (ADR 0008): on github.com, with `GITHUB_TOKEN`, a Linear card opens its pull request too. Without a token, or on another host, nothing is published and the startup log says so.
- **Never an automatic re-run.** A card left in a claim state with no live agent (restart, failed update) gets a comment and moves to `Blocked` (stale claim, ADR 0002). The only way to dispatch it again is deliberate: move the card back to its trigger state.

## States (default `builder` rule)

| State | Who | Effect |
|---|---|---|
| `Next` + label + unowned | human | the dispatcher moves it to `In progress`, opens a run, comments "Run started" and starts the builder |
| `In progress` | agent | moving the card out of this state cancels the agent |
| `In review` | dispatcher | the agent reported `done` on a standalone card or on a sub-card without autopilot; the comment gives the pull request, branch, commits and summary |
| `Done` | dispatcher | a sub-card under autopilot integrated onto its spec's integration branch; the comment gives the integration branch, commits and summary, no pull request. Or a spec whose sub-cards are all `Done` with nothing left to deliver; comment "Spec done", no pull request |
| `Blocked` | dispatcher | the agent reported `blocked` or crashed, publishing failed, or a sub-card's rebase conflicts; the comment gives the reason |

"Unowned" applies to GitHub: the card has neither an assignee nor a `Driver` value.

## Runs

Each execution of an agent on a card is a **run**, identified by `<owner>/<repo>/<card-key>/<n>` (`n` counts the runs already recorded for the card, so a re-dispatch or a chained rule opens a new one). On claim, the "Run started" comment gives the run id, the driver (`model@harness`) and the sandbox; on Linear it replaces the former claim comment.

Every run ends with an outcome:

| Outcome | Meaning |
|---|---|
| `done` | the agent finished |
| `blocked` | the agent reports it cannot go further |
| `failed` | the agent crashed or publishing failed |
| `stopped` | the card moved, or the dispatcher shut down cleanly |
| `interrupted` | the dispatcher died under the run (crash, killed process, machine restart); recorded at its next start |

Runs are recorded on disk and shown by the dashboard: see [Records and dashboard](records-and-dashboard.md).

## Branches and repository

`REPO_PATH` is a local checkout of the repository whose issues are on the board. Each run gets its own worktree there, under `.sandcastle/`, on the branch and from the base the dispatcher gives it: for a card, its `agent/<card-key>` branch.

- A new branch forks from `origin/<BASE_BRANCH>` (`main` by default), fetched at startup and before each poll that starts an agent: a merged pull request is visible to the next agent without touching the `REPO_PATH` checkout (ADR 0005).
- If the fetch fails, no agent starts and cards stay in their trigger state until the next poll.
- An `agent/<card-key>` branch that already exists keeps its history: to rerun a card on up-to-date code, delete the branch first.
- For a bare repository with worktrees, add `.sandcastle/` to `.bare/info/exclude`.

## Ignored cards

A card in a trigger state that the dispatcher does not take is an **ignored card**, with the condition it lacks:

| Reason | Case |
|---|---|
| `not delegated` | the card lacks the activation label |
| `unwatched repository` | an issue from another repository on the GitHub project |
| `Driver present` | the card has a `Driver` value (GitHub) |
| `assignee present` | the card has an assignee (GitHub) |
| `open blocker` | a card blocks it and is not yet in the board's `Done` state |
| `nested spec` | a sub-card that has sub-cards of its own |
| `spec without autopilot` | a spec in `Next` without the label that chains it |
| `publishing disabled` | a spec, or a sub-card under autopilot, on a repository that does not publish |
| `sandbox target not supported by the rule's harness` | the rule's harness does not run on the card's sandbox (a `pi` rule on an `agent:cloud` card) |

When several conditions are missing, `not delegated`, `unwatched repository`, `Driver present` and `assignee present` are reported in that order. All of them are checked before the claim, so the card stays in its trigger state.

A card with an open blocker is claimed on the tick after its last blocker moves to `Done`.

The activation label must exist on the board, otherwise the dispatcher sees no card at all — the safe behaviour.

## Cancellation

When the card of a running agent leaves its claim state, the agent is stopped and the comment names the state the card went to and, if the board ignores it there, the reason:

- `card was moved to "Next" (ignored: Driver present)`
- `card was moved to "Done"`
- a card still in its claim state but no longer delegated says so: `card in "In Progress" is no longer delegated to agents`
- a card the board can no longer find: `card left the states the dispatcher watches`

To detect this, the dispatcher passes `listCards` the cards of its running agents, plus the delegated specs of those that are sub-cards (`running`), and the board returns the ones that no longer qualify, wherever they are (`departed`).

Stopping a spec also stops all of its work: see [Specs and autopilot](specs-and-autopilot.md#stopping-a-spec).

## Slot order

`MAX_CONCURRENT` caps the number of simultaneous runs. When more runs could start than there are free slots, the dispatcher serves the cards of the rightmost states first (the order of `Board.states()`: the Status options on GitHub, the workflow states sorted by `position` on Linear), then, within a column, the order in which the adapter lists the cards; the others wait with `no free slot`.

The APIs were **not checked online**: column order is available on both sides. The order of cards *within* a column is not confirmed: the GitHub Projects v2 API does not document that `items` follows the board position, and Linear exposes it as `Issue.sortOrder`, which the adapter does not read yet. Without an established order, column order then listing order applies (see #17).

## Rules

Rules live in `packages/dispatcher/src/config.ts` (state names match the board's actual options). A rule maps a trigger state to an agent role, a claim state, and success and failure states. Rules can chain: one rule's `success` can be another's `trigger` (builder, then reviewer).

At startup, `validateConfig` rejects configurations that are ambiguous or would loop, and boards without a `Done` state or without a waiting state (`Ready`).
