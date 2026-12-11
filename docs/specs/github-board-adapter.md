# Spec: GitHub Projects v2 board adapter for the dispatcher

Status: accepted (grilled with the user, decisions in `CONTEXT.md` and `docs/adr/0001-*`, `0002-*`)

## Problem Statement

The dispatcher only talks to Linear today. The user manages `psst` on a GitHub Projects v2 board and wants the same loop there: a card dropped in `Ready` is picked up by an agent that implements it, and the card moves through `In progress` to `In review` as the work happens — ending with a pull request. Today that whole sequence is manual, and the dispatcher offers no GitHub adapter, no way to publish an agent's work as a PR, and a recovery rule (automatic re-queue) that would silently duplicate work once ownership markers exist.

## Solution

Add a second board adapter behind the existing `Board` interface, selected by configuration (`BOARD=github`). The GitHub adapter reads and writes the project's Status field, filters cards exactly like the Linear one, and adds the ownership markers the team already uses on cards: an assignee (the token owner) and a `Driver` value (the model name).

When a builder agent reports `done`, the dispatcher host pushes the agent's branch and opens a pull request ("Part of #N", never auto-closing the issue), then comments on the card with the PR link and moves it to `In review`. A stale claim — a card left in a claim state with no live agent — is commented and moved to `Blocked`; no agent is ever re-run automatically. Publish failures are retried a bounded number of times, then the card goes to `Blocked` with an explanation.

## User Stories

1. As a user of the `psst` board, I want a card sitting in `Ready` with the `ready-for-agent` label and no assignee and no `Driver` value to be claimed automatically, so that I never have to triage eligible work by hand.
2. As a user, I want a claimed card to move to `In progress` and gain an assignee (the token owner) and a `Driver` (the model name), so that the board visibly shows who is working on it and with which agent.
3. As a user, I want cards that are not delegated, or cards with an assignee or `Driver`, to be ignored by the dispatcher, so that my regular team work is never picked up by an agent.
4. As a user, I want the agent to receive only the card's title and description and to report a structured `{status, summary}`, so that no board or GitHub credential ever enters the sandbox.
5. As a user, I want the agent's work to be pushed from the dispatcher host once it reports `done`, so that the sandbox stays credential-free and the branch exists even if the agent dies after committing.
6. As a user, I want a pull request to be opened for each finished card, titled after the card and referencing it as "Part of #<number>", so that the work is reviewable without auto-closing the issue.
7. As a user, I want the card to move to `In review` with a comment linking the PR, the branch and the commits, so that "card in `In review`" always means a real PR exists.
8. As a user, I want a card whose agent reports `blocked` to move to `Blocked` with the agent's summary, so that I know why work stopped.
9. As a user, I want a card whose agent crashes to move to `Blocked` with the failure reason, so that nothing is left silently mid-flight.
10. As a user, I want a transient push/PR failure to be retried a bounded number of times before giving up, so that a hiccup does not block the whole pipeline.
11. As a user, I want a card still in a claim state with no live agent behind it (dispatcher restart, failed board update) to be commented and moved to `Blocked` — never re-run automatically — so that no work is duplicated and I decide whether to re-dispatch it myself by moving it back to `Ready`.
12. As a user, I want the dispatcher to keep working on other cards when the board rejects an update for one card, so that one bad card does not starve the rest.
13. As a user, I want draft items and pull requests on the project to be ignored, so that only real issues are ever dispatched.
14. As a user, I want cards in `Done` to be left untouched, so that closing work stays a human action.
15. As a user, I want the GitHub deployment to use the board's actual Status option names (case-sensitive), so that startup validation passes against the real board.
16. As a user, I want `ready-for-agent` to be the default delegation label for the GitHub board while `agent` stays the default for Linear, so that each deployment matches its team's vocabulary.
17. As a user, I want one dispatcher process per repository, each configured with a token scoped to that repository, so that the blast radius of any token stays minimal.
18. As a user, I want the Linear adapter and workflow to keep behaving exactly as they do today, so that the MEN team is unaffected by this change.
19. As a user, I want a card the human moves out of `In progress` while the agent runs to cancel the agent and leave the card where the human put it.
20. As a user, I want missed polls and restarts to heal on the next tick, so that no database or webhook is required.

## Implementation Decisions

- **Second adapter, one interface.** A new GitHub board adapter implements the existing `Board` contract (`states`, `listCards`, `moveCard`, `comment`), speaking GraphQL directly with an injectable `fetch`, mirroring the Linear adapter. No change to the `Board` interface's read/move/comment surface.
- **State = Status field.** A card's state is the value of the project's Status single-select field. `states()` returns the field's option names; `moveCard` resolves a state name to its option id (cached, one field query). Startup `validateConfig` therefore checks the GitHub rules against the real board options — which are `Ready`, `In progress`, `In review`, `Blocked`, `Backlog`, `Done` (case-sensitive). The issue's own open/closed state is never read or written.
- **Cards are issues only.** `listCards` returns only items whose content is an issue (draft items and pull requests excluded), following pagination. Delegation is read from the issue's labels; on `Ready` cards, the dispatch predicate also requires no assignee and no `Driver` value.
- **Claim writes ownership markers.** Beyond moving the card to `In progress`, claiming sets the issue assignee (the token owner) and writes the `Driver` text field with the rule's model name. This is a board-specific step the dispatcher triggers after the claim move via an optional adapter capability; the Linear adapter does nothing extra.
- **Publish seam.** The dispatcher gains an optional `Publisher` injected alongside the runner: `publish(card, {branch, commits}) → {url} | null`. It runs after a `done` outcome, before the comment and the move to the success state; the comment includes the PR url when one was returned. Adapters without a publisher publish nothing (Linear, tests), and the dispatcher treats a missing publisher as a no-op.
- **Host publishes PRs.** The GitHub publisher pushes the worktree's branch through the repository's existing `origin` remote (a thin injected git runner, no shell scripting in the adapter) and opens the pull request via GraphQL — title from the card, body from the card description plus a "Part of #<number>" reference. No `Closes`, so merging never auto-closes the issue. Push/PR is retried with bounded backoff (3 attempts); exhausted retries surface as a failure.
- **Publish failure is a failure.** When publishing fails after retries, the dispatcher comments and moves the card to the rule's failure state — never re-queues, never re-runs the agent.
- **Stale claims go to Blocked.** The automatic re-queue of orphaned claims is removed. A card found in a claim state with no live agent is commented ("dispatcher restarted or board update failed; work may exist on the branch; move the card back to `Ready` to re-dispatch") and moved to `Blocked` (ADR 0002).
- **Configuration selects the board.** `BOARD=github|linear` picks the adapter in the entry point. Per-board defaults for the delegation label (`ready-for-agent` on GitHub, `agent` on Linear, both overridable) and for the rule state names (GitHub rules use the board's real option names). GitHub needs its own required variables: token, owner, repository name, project number, and the `Driver` field name. The repo path, poll interval, concurrency, cloud label and agent env behave unchanged.
- **One process per repository.** A GitHub deployment runs one dispatcher per repository with a fine-grained PAT scoped to that repository (Projects read/write, Contents read/write, Pull requests read/write, Metadata read). The adapter class is generic; the instance is configured per repo.
- **Sandbox stays credential-free.** Board and GitHub tokens live on the host only (ADR 0001). Push/PR works for the local (Seatbelt) sandbox whose worktrees live under the repo path; the cloud (E2B) sandbox stays unsupported for publishing (documented limitation).

## Testing Decisions

- **What makes a good test:** only external behavior through public seams, with expected values from an independent source (literal GraphQL payloads, worked examples) — never implementation details. Prior art: the `LinearBoard` tests stub `fetch` and assert the queries, variables, authorization and mapping to `Card`; the `Dispatcher` tests drive `InMemoryBoard` with a `ControlledRunner` and assert board state and comments.
- **Seams under test (confirmed with the user):**
  1. `GitHubBoard` against a stubbed GraphQL endpoint: `states()` from Status options, `listCards` (state+label filter, dispatch predicate on `Ready`, draft/PR exclusion, pagination), `moveCard` (state name → option id), `comment` (agent-role prefix), `claim` ownership markers, GraphQL error surfacing.
  2. `loadConfig`: `BOARD` selection, per-board label and rule defaults, required GitHub variables, missing-env errors.
  3. `Dispatcher`: stale claim → `Blocked` + comment (replacing the re-queue test), `done` → publish → comment with PR url → success state, publish failure after retries → `Blocked` + comment without re-run, no publisher → unchanged behavior.
  4. `GitHubPublisher`: bounded retries with the injected git runner and a stubbed GraphQL endpoint; PR mutation payload and returned url.
- **Not unit-tested** (thin or covered by integration): the concrete `git push` invocation beyond the injected runner, Seatbelt/E2B provider wiring, and the exact polling loop in the entry point.

## Out of Scope

- Chained roles beyond `builder` (reviewer/merger) — the mechanism stays, no new rule ships.
- Webhooks: the adapters stay level-triggered pull; a webhook would only be a wake-up hint.
- Auto-closing issues on merge (`Closes #N` deliberately rejected).
- Cloud (E2B) sandbox publishing — documented as unsupported for now.
- Multiple boards in one process; each deployment is one board per process.
- Watching PR lifecycle (merge/close) or moving cards to `Done`.
- Any change to the Linear adapter's behavior or to the MEN rules.
- GitHub REST API; GraphQL only.
- Refining the `Driver` field beyond the model name.

## Further Notes

- Board ground truth was read live: the Status field options are `Backlog`, `Ready`, `In progress`, `In review`, `Blocked`, `Done`; a text-type `Driver` field already exists on the project. The GitHub default rules must use the board's real names (`In progress`, `In review`), not the MEN-case variants.
- Domain vocabulary is captured in `CONTEXT.md` (dispatch predicate, delegated, stale claim, assignee, Driver, agent role); ADR 0001 covers host-side PR publishing, ADR 0002 the no-re-run rule.
- The spec lives in the repository because `baton` has no issue tracker configured yet; migrate to an issue when the project gains a remote and a tracker.
