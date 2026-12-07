# 05: The full GitHub loop, wired and documented

**What to build:** Starting the app with a GitHub configuration runs the loop end to end: a card in `Ready` with the `ready-for-agent` label, no assignee and no `Driver` is claimed (`In progress`, assignee, `Driver`), built by a sandboxed agent, published as a pull request, commented and moved to `In review` — or to `Blocked` on failure, stale claim, or exhausted publish retries. The entry point wires the configured board and publisher together, README and environment example document the GitHub setup (variables, one process per repository, cloud sandbox limitation, board's real Status option names), and all known-limitation notes stay accurate.

**Blocked by:** 01, 02, 03, 04

**Status:** ready-for-agent

- [ ] The entry point builds the configured board and publisher from the environment
- [ ] A local smoke run of the whole loop succeeds against a repository on the machine
- [ ] README and environment example describe the GitHub deployment accurately, including the one-process-per-repo model, the cloud limitation, and the case-sensitive Status option names
- [ ] The Linear deployment documentation and defaults remain intact
