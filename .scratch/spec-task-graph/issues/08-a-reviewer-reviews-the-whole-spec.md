# 08: A reviewer reviews the whole spec before it closes

**What to build:** Closing a spec starts with a **reviewer** run on the integration branch, before the closing integrator. Given the spec's title and description, it runs `/code-review` on the spec's diff against the base and applies its fixes. Its commits are landed on the integration branch like a sub-card's, with an integrator on conflict as ticket 07 does. The closing integrator then rebases onto `main`, so the branch that goes up for review is up to date and green, review fixes included. If the reviewer reports `blocked` or crashes, the spec moves to `Blocked`, and moving it back to `Ready` restarts closing from the reviewer. The existing reviewer manifest is used, with a new closing prompt. Spec: "Closing a spec is a chain of runs on the spec".

**Blocked by:** 06

**Status:** done
**Assignee:** Sylvain Fraïssé

- [x] When the last sub-card is done, a reviewer run starts first; the integrator starts only after the reviewer's commits are landed
- [x] The reviewer's prompt carries the spec's title and description and asks for fixes, not comments
- [x] A reviewer `blocked` or crash moves the spec to `Blocked`; `Ready` restarts closing from the reviewer
- [x] The reviewer run is recorded as a run of the spec, with its role

**Landed:** closing a spec starts with a **reviewer** run (role `reviewer`, the existing `skills/reviewer.json` manifest, a new closing prompt `prompts/reviewer.md`) on the integration branch `agent/<spec-key>`, recorded as a run of the spec. Its prompt carries the spec's title and description and the fetched base (`BASE_BRANCH`, passed through `promptArgs`, since Sandcastle's `TARGET_BRANCH` is the host's checked-out branch). It runs `/code-review` on `git diff <base>...HEAD` and commits the fixes, not comments. On `done` the host lands its commits through the sub-card path (`integrate`), so a conflict hands the branch to an integrator in the same slot. Only then does the closing integrator open as the spec's next run, keeping the slot. A reviewer `blocked` or crash, or a landing that fails, moves the spec to `Blocked`, and `Ready` restarts closing from the reviewer. Each closing run first resets the host's copy of the integration branch to its fetched tip (`IntegrationBranches.reset`, `git branch --force`). Without it, a reused local branch kept a previous run's history, and the lease push could overwrite a commit pushed while the reviewer ran; a real-git test reproduces the case. The closing integrator's prompt now rebases onto `BASE_BRANCH` instead of `TARGET_BRANCH`. Verified with `npm run typecheck` and `npm test` (all green).
