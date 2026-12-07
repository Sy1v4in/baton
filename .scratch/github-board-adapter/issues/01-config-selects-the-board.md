# 01: The configuration selects the board adapter

**What to build:** Starting the dispatcher for a GitHub board instead of a Linear team is a configuration choice, not a code change. A `BOARD=github|linear` setting picks the adapter at startup. A GitHub deployment requires its own variables (token, owner, repository, project number, the name of the `Driver` field) and defaults its label gate to `ready-for-agent`; the Linear deployment keeps its current defaults and required variables untouched. Startup still names every missing variable, and an unknown board choice is rejected.

**Blocked by:** None (can start immediately)

**Status:** in-progress

- [ ] A `BOARD` setting selects the GitHub adapter's configuration when set to `github`, and the Linear adapter's when set to `linear` (or unset)
- [ ] A GitHub configuration requires the GitHub variables and names every missing one together
- [ ] The GitHub defaults use the board's real Status option names (`Ready`, `In progress`, `In review`, `Blocked`) and the `ready-for-agent` label gate
- [ ] The Linear defaults (`agent` label, MEN rules) are unchanged and still pass their existing tests
- [ ] An invalid board choice is rejected at startup
