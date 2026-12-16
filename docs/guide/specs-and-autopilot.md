# Specs and autopilot

A **spec** is a card with sub-cards; a **sub-card** is one slice of it. A spec is never built as a single unit: its sub-cards are, one run each, and the spec closes once they are all `Done`. Design decision: ADR 0009. Base lifecycle: [Card lifecycle](card-lifecycle.md).

## The two modes of a sub-card

A sub-card lands in one of two **modes**, set when it is claimed and kept until its run ends: it is **under autopilot** when its spec is delegated and carries `autopilot` at that moment. Adding or removing the label while it runs does not change where its work lands.

In both modes, when a sub-card is claimed, its spec moves to the claim state if it is not there yet, with no ownership marker and with a "Spec started" comment.

### Without autopilot

The sub-card is built like a standalone card:

- its `agent/<key>` branch forks from `origin/main`; no integration branch is created or touched;
- when the builder reports `done`, the host opens its own pull request against `main`; the sub-card moves to `In review` with the comment of a standalone card and the pull request link, and no integrator runs for it;
- on a repository that does not publish, it is built there like a standalone card;
- it keeps blocking the sub-cards it blocks until a human moves it to `Done`, once the pull request is merged: the next sub-card then forks from a `main` that contains it.

### Under autopilot

The sub-card is built on its spec's **integration branch**, `agent/<spec-key>` on `origin`:

1. The integration branch is created on `origin` from the fetched base if it is missing, then fetched, and the sub-card's `agent/<key>` branch forks from it.
2. When the builder reports `done`, the host rebases the sub-card's commits onto the fetched tip and pushes as a fast-forward, in a temporary detached worktree: neither the branch checked out in `REPO_PATH` nor the sub-card's branch moves (`packages/dispatcher/src/integration.ts`).
3. The sub-card moves to `Done` with no pull request, which unblocks the sub-cards it blocks.

Commits someone else pushed to the integration branch are kept: a push rejected because the remote moved fetches again, rebases again and retries (3 times at most). A failing push reuses the publisher's 3 attempts with backoff, then the sub-card moves to `Blocked`.

**A conflicting rebase is not the end.** The dispatcher starts an **integrator run** on the same sub-card, in the same slot and without moving it (role `integrator`, prompt `integrator-sub-card`, which orders it to resolve against the integration branch, manifest `skills/integrator.json`). Each integrator is a run of its own on the sub-card, numbered next; when it reports `done`, the host tries to land the sub-card again, and the sub-card moves to `Done`. At most three integrators are started for one integration; beyond that, or if an integrator reports `blocked` or crashes, the sub-card moves to `Blocked` with the reason, and its spec stays `In progress`.

## Autopilot

A spec builds itself when a human puts the `autopilot` label on it (configurable, `AUTOPILOT_LABEL`). There are two ways to switch it on:

- put the label on a spec in `Next`, which the dispatcher claims to `In progress`;
- or on a spec already `In progress` because one of its sub-cards was claimed.

While the spec sits in its claim state and carries the label, every tick **promotes its frontier**: each sub-card that waits in the board's waiting state (`Ready`), is delegated, has no open blocker and has no sub-cards of its own moves to `Next`. The waiting state is part of every board's defaults (`Ready` on both GitHub and Linear) and its presence is checked at startup.

The usual path then takes the sub-card on the next tick: independent sub-cards start in parallel within the slot limit (`MAX_CONCURRENT`), the others wait in `Next` with `no free slot`. When a sub-card is integrated and moves to `Done`, the ones it blocked are promoted on the next tick, and so on until the last one; the spec then closes as described below.

- A sub-card in `Blocked`, `In review` or `Done` is never promoted, so it is never restarted on its own.
- A sub-card that is not delegated is left to humans, and those it blocks wait for a human to move it to `Done`.
- Removing the label stops promotion: running sub-cards finish and land, those already promoted to `Next` still start when a slot frees up, the others stay in `Ready`; putting the label back resumes the chain.
- Without the label, a sub-card starts only when a human moves it to `Next`, and goes up as its own pull request.

A spec in `Next` carrying `autopilot` is claimed into its claim state with no ownership marker and no builder: it is never built as a unit, and it is never a stale claim.

## Closing a spec

When **all of a spec's sub-cards are `Done`**, what it has left to deliver decides how it ends, not its mode, which may have changed along the way. The host fetches the base and the integration branch, and checks whether the latter carries commits the base does not have (`integration.undelivered`; a missing branch carries none).

### Nothing to deliver

Each slice reached `main` through its own pull request, or the repository does not publish: the dispatcher moves the spec to `Done` with a "Spec done" comment saying its sub-cards were delivered by their own pull requests, with no closing run and no slot.

### Undelivered work

At least one sub-card was integrated under autopilot and not delivered yet, including in a spec that mixed both modes: the dispatcher **closes the spec** in one pull request, while the spec stays `In progress` (a spec in `Next` without autopilot is an ignored card).

Closing is a chain of runs of the spec, in a single slot taken like any run. Each closing run starts from the fetched tip of the integration branch: the host resets its own copy of the branch to it (`integration.reset`), which would otherwise keep a previous run's history, and a commit pushed during closing is never overwritten by the push with lease.

1. **Reviewer run** (`reviewer`, closing prompt `prompts/reviewer.md`, manifest `skills/reviewer.json`) on the integration branch: with the spec's title and description, it runs `/code-review` on the whole spec's diff against the base and applies its fixes as commits, not comments. Its commits land on the integration branch like a sub-card's, with an integrator on conflict. A reviewer that reports `blocked` or crashes, or a failed landing, moves the spec to `Blocked`; moving it back to `Next` restarts closing from the reviewer.
2. **Integrator run** (`integrator`, its own role and prompt, manifest `skills/integrator.json`): it works the integration branch, review fixes included, rebases it onto `origin/main`, builds and runs the checks. When it reports `done`, the host pushes the branch with `--force-with-lease` against the tip fetched before the run (`integration.close`): a refused lease (the remote moved) restarts the integrator from the new tip, within the bound of 3 attempts.
3. **Publishing** opens the pull request, which references the spec without closing it ("Part of #N"), or returns the pull request already open for the branch (reopening a spec updates its pull request), and the spec moves to `In review` with the link.

An integrator that reports `blocked` or crashes, or a failed push or publish, moves the spec to `Blocked`; moving it back to `Next` claims it again and restarts closing. A closing run left `interrupted` by a restart turns a spec that still has work to deliver into a **stale claim** (`Blocked`): it never restarts on its own.

## Stopping a spec

A spec is a single switch for all its work. When it leaves its claim state, or is no longer delegated there, the dispatcher stops its closing runs and the agents of its sub-cards, builders and integrators alike, and each stopped run comments, naming the spec and where it went:

- `` spec `MEN-9` was moved to "Backlog" ``
- `` spec `MEN-9` in "In Progress" is no longer delegated to agents ``

Stopped sub-cards stay in their claim state: on the next tick they are stale claims, moved to `Blocked` with the usual comment, and a human restarts each one by moving it back to `Next`. `Done` sub-cards stay `Done` and the integration branch is kept.

Removing `autopilot` only stops promotion.

## A spec that is not delegated

A spec without the activation label is invisible to the dispatcher: never claimed, moved, reconciled or closed, and its `autopilot` has no effect. A delegated sub-card of such a spec is built without autopilot (from `main`, to its own pull request), the spec stays where it is, and nothing that happens to the spec stops its agent.
