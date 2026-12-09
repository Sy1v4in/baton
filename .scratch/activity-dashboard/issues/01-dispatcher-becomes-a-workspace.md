# 01: Today's code becomes the `dispatcher` workspace

**What to build:** The repository becomes an npm workspace root, and today's dispatcher (its sources, tests, prompts, skills and extensions, moved together so their package-relative paths keep resolving) becomes the `dispatcher` package. Nothing changes for the operator: the same commands start, test and typecheck the dispatcher from the repository root, the `.env` files stay at the root, and the README and ADR references point at the new locations. This makes room for the `dispatcher-records` and `dashboard` packages (spec: `docs/specs/activity-dashboard.md`, "Workspaces").

**Blocked by:** None (can start immediately)

**Status:** done (merged into `feat/activity-dashboard`)

- [x] `npm start`, `npm run start:pi`, `npm test` and `npm run typecheck` work from the repository root as before
- [x] `.env` and `.env.pi` are still read from the repository root
- [ ] Prompts, vendored skills and pi extensions are still found at run time (existing tests cover it, and a real start reaches "Watching ...") — unverified: a real start was not run: no board credentials; modules load and startup stops at config
- [x] README and ADR references to moved paths are updated
- [x] No behaviour change: the whole existing suite passes unchanged apart from import paths
