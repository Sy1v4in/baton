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

**Status:** done
**Assignee:** Sylvain Fraïsse

- [x] Integration branch module, tested against real git repositories (origin + host clone): ensure creates the branch from the base and keeps an existing one; land rebases and fast-forwards; land reports a conflict with its files; a commit pushed between fetch and push is kept after a retry; the host checkout is untouched
- [x] Claiming a sub-card moves its spec to `In progress` without ownership markers
- [x] A sub-card's run forks from `origin/agent/<spec-key>`, and the next sub-card sees the previous one's code
- [x] A landed sub-card moves to the done state with a comment naming the integration branch and its commits; no pull request is opened
- [x] A conflicting rebase, or exhausted push retries, moves the sub-card to `Blocked` with the reason; the spec stays in `In progress`
- [x] Standalone cards still publish a pull request and move to `In review` (regression test)
- [x] README card cycle describes sub-cards landing `Done`

**Landed:** a new host-side module, `packages/dispatcher/src/integration.ts`, owns a spec's integration branch `agent/<spec-key>` on `origin` behind the `IntegrationBranches` seam. `ensure` creates the branch from the fetched base when `ls-remote` does not list it, and keeps an existing one. `refresh` fetches the branch like the base, into its remote-tracking ref. `land` rebases the sub-card's commits in a detached, temporary worktree outside `REPO_PATH`, so neither the host's checked-out branch nor the sub-card's own branch moves. It then pushes fast-forward: a `[rejected]` push refetches and rebases again, up to 3 times. Other push failures reuse the publisher's bounded retries, now shared in `retries.ts`. A conflict is aborted and reported with its unmerged files. The module runs one git operation at a time, so sub-cards finishing together never contend for ref locks, and cleanup never turns a landing into a failure. It is wired only when the repository publishes; a spec or sub-card needs both the publisher and the integration branches, else it is ignored as `publishing disabled`. The dispatcher ensures and fetches the integration branch before a sub-card is claimed (a failure leaves it waiting as `base fetch failing`). It then claims the spec into its claim state once per tick, without ownership markers and with a "Spec started" comment. The builder forks from `origin/agent/<spec-key>`. A `done` lands the sub-card and moves it to the board's done state, with a comment naming the integration branch and the landed commits, and no pull request. A conflict or a failed landing moves it to `Blocked` with the reason, leaving the spec in progress. Standalone cards still publish and go to `In review`. Verified with `npm run typecheck` and `npm test` (all green), including real-git tests of the module (origin, host clone, and a second clone pushing meanwhile) and dispatcher tests with a fake integration seam.
