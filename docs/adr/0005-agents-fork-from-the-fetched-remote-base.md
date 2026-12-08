# Agents fork from the fetched remote base, not the host's HEAD

A new `agent/<card-key>` branch is created from `origin/<BASE_BRANCH>` (default `main`), which the host fetches at startup and again in every poll that starts at least one agent. Before this, the runner passed no base to Sandcastle, so branches forked from whatever `HEAD` the `REPO_PATH` checkout had, and nothing ever fetched it. A card blocked by another one then started on code that predated the blocking card's merged pull request, and the agent reported it could not find that code.

Fetching into the remote-tracking ref with an explicit refspec (`+refs/heads/<branch>:refs/remotes/origin/<branch>`) keeps the host checkout untouched, which may hold someone's local work, and also works in a bare clone without a configured fetch refspec. Pulling into `REPO_PATH` instead would move a branch a human may be using.

The fetch runs once per poll, shared by every agent that poll starts, so concurrent runs never contend for git's ref locks, and an idle poll never reaches the remote. A failed fetch starts no agent: the cards stay in their trigger state and the next poll retries. Running on stale code would bring back the original failure without anyone noticing.

Trade-offs accepted:

- An agent can no longer start from a local, unpushed branch by checking it out in `REPO_PATH`. `BASE_BRANCH` names any branch of `origin` instead.
- An `agent/<card-key>` branch that already exists keeps its history, because Sandcastle only uses the base to create a branch. Re-running a card on fresh code means deleting its branch first. Rebasing it automatically could rewrite work a previous run committed.
