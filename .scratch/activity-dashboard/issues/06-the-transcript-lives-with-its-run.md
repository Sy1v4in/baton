# 06: The transcript lives with its run

**What to build:** The harness's session file for a run (its **transcript**) lands in the run's directory instead of the operator's personal Claude Code or pi home, and the run page shows it, once the run is over, in its own tab. Each harness points its host-side session directory at the run directory (`hostProjectsDir` for Claude Code, `hostSessionsDir` for pi), behind the harness seam (ADR 0003). When the run closes, the writer redacts the transcript with the same exact-value replacement as the timeline. Spec: "Runner and harnesses", "Writer", "Dashboard server".

**Blocked by:** 05

**Status:** done (merged into `feat/activity-dashboard`)

- [ ] After a Claude Code run and after a pi run, the transcript is in the run's directory and nothing new is written under `~/.claude/projects` or `~/.pi/agent/sessions` — unverified: covered by harness tests on the host session dir options; no real Claude Code or pi run was made
- [x] The stored transcript contains no injected secret value
- [x] `GET /api/runs/<run id>/transcript` serves it; a run without a transcript (still running, or a harness that produced none) answers clearly
- [x] The run page shows the transcript in a tab separate from the timeline
- [x] Harness tests cover the host session directory option for both harnesses
