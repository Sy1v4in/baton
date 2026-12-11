# 05: A sub-card builds on its spec's integration branch and lands `Done`

**What to build:** Switching on a sub-card builds it on its spec's **integration branch**, and integrating it moves it to `Done` without a pull request. Step by step:

1. When the sub-card is claimed, its spec moves to `In progress` if it is not already there, without ownership markers.
2. The integration branch `agent/<spec-key>` is created on `origin` from the fetched base if missing.
3. It is fetched before the sub-card forks, and the sub-card's `agent/<key>` branch forks from it.
4. When the builder reports `done`, the host rebases the sub-card's branch onto the fetched tip and pushes fast-forward.
5. The sub-card moves to the done state, with a comment naming the integration branch and the commits. Its dependents are now unblocked.

Commits someone pushed to the integration branch are kept. If the fast-forward push is rejected because the remote moved, the host refetches, rebases again and retries, within a bound. Push failures reuse the publisher's bounded retries, and once exhausted the sub-card goes to `Blocked`. A rebase that conflicts sends the sub-card to `Blocked` with the conflicting files for now; ticket 07 replaces this with an integrator.

All the git work lives in a new host-side integration branch module (ensure, refresh, land) that never touches the branch checked out in `REPO_PATH`. Spec: "New host seam: the integration branch", "Integrating a sub-card continues its job"; ADR 0009; `CONTEXT.md` (Integration branch, Integrated).

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Integration branch module, tested against real git repositories (origin + host clone): ensure creates the branch from the base and keeps an existing one; land rebases and fast-forwards; land reports a conflict with its files; a commit pushed between fetch and push is kept after a retry; the host checkout is untouched
- [ ] Claiming a sub-card moves its spec to `In progress` without ownership markers
- [ ] A sub-card's run forks from `origin/agent/<spec-key>`, and the next sub-card sees the previous one's code
- [ ] A landed sub-card moves to the done state with a comment naming the integration branch and its commits; no pull request is opened
- [ ] A conflicting rebase, or exhausted push retries, moves the sub-card to `Blocked` with the reason; the spec stays in `In progress`
- [ ] Standalone cards still publish a pull request and move to `In review` (regression test)
- [ ] README card cycle describes sub-cards landing `Done`
