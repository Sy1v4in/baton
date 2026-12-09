# 08: Runs cut by a restart are closed as interrupted

**What to build:** A run the dispatcher could not finish (crash, killed process, machine restart) no longer looks open forever. At startup, before its first tick, the dispatcher closes every run still open in the records as `interrupted`, with a timeline event saying so: no agent survives the loss of its dispatcher, and only the dispatcher could publish its work. The stale-claim comment that follows on the card links to the card's latest run. The run page and the status panel then show `interrupted` instead of "presumed interrupted". Spec: "Writer", "Dispatcher"; `CONTEXT.md` (Run outcome, Stale claim).

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] Runs left open by a previous process are closed as `interrupted` at startup, whatever their card's current state
- [ ] Runs closed normally are left untouched by the sweep
- [ ] The stale-claim comment carries the link to the card's latest run when `DASHBOARD_URL` is set
- [ ] After a restart, the formerly presumed-interrupted run shows as `interrupted`
- [ ] Dispatcher-to-records tests cover the sweep and the stale-claim link
