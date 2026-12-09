# 11: File reads and edits show up on the timeline

**What to build:** The live timeline shows which files the agent reads, edits, writes and searches, not only its shell commands. Sandcastle only types four tools (`Bash`, `WebSearch`, `WebFetch`, `Agent`); everything else arrives as raw lines. Each harness gains a parser, behind the harness seam (ADR 0003), that turns its own raw output lines (Claude Code stream JSON, pi events) into agent tool events, which the run's timeline records next to the typed ones without duplicating them. Raw lines stay recorded for debugging. Spec: "Runner and harnesses".

**Blocked by:** 05

**Status:** done (merged into `feat/activity-dashboard`)

- [x] Claude Code raw lines for Read, Edit, Write, Grep and Glob become tool events with their file or pattern
- [x] pi raw lines for its file tools become tool events the same way
- [x] Tools Sandcastle already types are not recorded twice
- [x] Unknown or malformed lines are ignored without failing the run
- [ ] Parser tests use sample lines from each harness, in the existing harness test files — unverified: samples derived from Sandcastle 0.14.0 parsers and pi docs, not captured from real runs
