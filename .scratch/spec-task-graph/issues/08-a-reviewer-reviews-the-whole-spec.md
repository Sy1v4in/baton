# 08: A reviewer reviews the whole spec before it closes

**What to build:** Closing a spec starts with a **reviewer** run on the integration branch, before the closing integrator. Given the spec's title and description, it runs `/code-review` on the spec's diff against the base and applies its fixes. Its commits are landed on the integration branch like a sub-card's, with an integrator on conflict as ticket 07 does. The closing integrator then rebases onto `main`, so the branch that goes up for review is up to date and green, review fixes included. If the reviewer reports `blocked` or crashes, the spec moves to `Blocked`, and moving it back to `Ready` restarts closing from the reviewer. The existing reviewer manifest is used, with a new closing prompt. Spec: "Closing a spec is a chain of runs on the spec".

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] When the last sub-card is done, a reviewer run starts first; the integrator starts only after the reviewer's commits are landed
- [ ] The reviewer's prompt carries the spec's title and description and asks for fixes, not comments
- [ ] A reviewer `blocked` or crash moves the spec to `Blocked`; `Ready` restarts closing from the reviewer
- [ ] The reviewer run is recorded as a run of the spec, with its role
