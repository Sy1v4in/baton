# 07: Each board has a status panel

**What to build:** The home page shows one panel per board telling the operator whether its dispatcher is alive and why cards are or are not moving. Every tick, the dispatcher rewrites the **dispatcher status** of each board it watches: board id (`github:<owner>/projects/<number>` or `linear:<teamKey>`), repositories, host and process id, last tick time and poll interval, slots used out of the maximum, base fetch state, the last poll failure with its consecutive count, and the verdict on each card in a trigger state: `running` (with its run) or `waiting` (no free slot, base fetch failing). At startup, a dispatcher refuses a board whose status is fresh (younger than two poll intervals) and was written by another live process on this host (ADR 0007).

The server derives liveness (stale after two poll intervals) and marks an open run whose board status is stale as presumed interrupted; it serves `/api/boards` and streams each new status over SSE. The home page follows prototype variant A: a panel per board with liveness, slots, failures, and Running and Waiting columns. Spec: "Dispatcher records layout", "Writer", "Dashboard server", "SPA".

**Blocked by:** 04

**Status:** done (merged into `feat/activity-dashboard`)

- [x] The dispatcher status is rewritten every tick, including after a failed poll (message and consecutive count) and a failed base fetch
- [x] Running cards link to their run; waiting cards name why they wait
- [x] A second dispatcher on this host refuses a board whose status is fresh and owned by another live process, and starts when the status is stale
- [x] `/api/boards` reports a board as stale after two poll intervals without a tick, and the panel flags it as stopped or stuck
- [x] An open run on a stale board is shown as presumed interrupted on its page
- [ ] The home page updates live from the status stream — unverified: typechecked and built; not exercised in a browser
- [x] Dispatcher-to-records tests cover the status and the guard; API tests cover liveness and presumed interruption
