# 05: The agent shows up live on the timeline

**What to build:** While an agent works, its run page updates live with what it says and the tools it calls, mixed in time order with the dispatcher's events. The runner switches Sandcastle to file logging inside the run's directory and forwards every agent stream event to the run's timeline: `text` and `toolCall` as agent events, `raw` lines as `raw` events. Before any line reaches the disk, the writer replaces the exact values the host injects into the sandbox (the gateway credential and the sandbox env values) with `[redacted]`. The server streams new timeline events and the run's closure over Server-Sent Events, and the run page appends them as they arrive, with agent/dispatcher filters and a raw toggle (hidden by default). Spec: "Runner and harnesses", "Writer", "Dashboard server".

**Blocked by:** 04

**Status:** done (merged into `feat/activity-dashboard`)

- [x] Agent `text` and `toolCall` events, and `raw` lines, land on the run's timeline in order, next to the dispatcher's events
- [x] The Sandcastle log file is written inside the run's directory
- [x] A secret value injected into the sandbox never appears in the timeline on disk, even when the agent prints it
- [x] `GET /api/runs/<run id>/events` streams new timeline events and the run's closure; a reconnecting client does not miss or duplicate events
- [ ] The run page appends events live, filters by source, and shows raw lines only when asked — unverified: typechecked and built; not exercised in a browser
- [x] Runner tests (injectable `runAgent`) show stream events reaching the run's sink; dispatcher-to-records tests cover redaction; API tests cover the stream
