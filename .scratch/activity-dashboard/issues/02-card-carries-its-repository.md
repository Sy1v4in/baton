# 02: A card carries its repository

**What to build:** Every card the board returns names the **repository** its work lands in (`owner/repo`), so that a card is identified by repository and key, not by key alone (two repositories on one board both have an issue `12`). The GitHub adapter reads it from the issue; the Linear adapter uses the configured repository, derived at startup from the `REPO_PATH` checkout's origin remote, and startup fails with a clear message when that remote cannot be read. See `CONTEXT.md` (Card, Repository).

**Blocked by:** 01

**Status:** done (merged into `feat/activity-dashboard`)

- [x] GitHub cards carry the repository of their issue
- [x] Linear cards carry the repository derived from the `REPO_PATH` origin remote (SSH and HTTPS remote URLs both parse)
- [x] Startup fails, naming the problem, when the origin remote is missing or unparseable
- [x] The in-memory board lets tests set a card's repository
- [x] Branch names and prompts are unchanged (`agent/<card-key>`)
