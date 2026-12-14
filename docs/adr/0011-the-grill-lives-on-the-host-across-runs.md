# The grill lives on the host, across runs

A card's grill is a live interview on a browser page, not an exchange of board comments, and it outlives the runs that carry it. Its state sits in a host directory that belongs to the card (`grills/<owner>/<repo>/<card-key>/` under `RECORDS_DIR`) and is mounted writable into the griller's sandbox; the dispatcher opens it on the griller's first claim, keeps one vendored grill-with-ui page server alive for each card in the griller's claim state, running or paused (restarting them at its own start), and stops it when the card leaves that state. A run that dies or pauses loses nothing: the next run of the griller rehydrates the grill from that state, and sends made while no agent listened are queued for it.

## Considered Options

- **Asynchronous rounds in card comments**, one run per round: fits the level-triggered dispatcher and the cloud sandbox, but a grill of twenty-odd questions becomes days of round-trips.
- **A live session held by one run**, page served from the sandbox: the whole grill dies with the run (a dispatcher restart sends the card to `Blocked`, ADR 0002) and the page is gone during a pause.
- **Resuming the harness conversation** (`resumeSession`): the transcript is only captured at the end of a run, so it is missing exactly when a crash makes resuming matter, and it is harness-specific.
- **The dashboard serving grill pages**: one URL, but it would make the dashboard a writer (ADR 0006) and require rewriting grill-with-ui's single-session server.

## Consequences

- Grills run in the local sandbox only: E2B cannot mount a host directory, so a cloud griller card is an ignored card until the factory leaves the workstation (#16).
- The agent needs no network path to the host for the grill: the protocol between it and the page is files (`state.json` patched atomically by the agent, `events.jsonl` appended by the page server).
- A run of the griller can end `paused` without concluding the grill, freeing its slot: the card stays in the griller's claim state, marked as paused, and is not a stale claim. Removing the mark resumes the grill; a send from the page removes it, so answering is the resume gesture. Board state alone cannot tell a resumed card from a crashed one (both sit in the claim state, unmarked, with no live run): the dispatcher's records do, through the outcome of the card's last run (`paused` versus `interrupted`). This makes the griller the first rule whose dispatch reads something off the board, durable host state only, so the dispatcher stays level-triggered.
- A grill stays open until it concludes, whatever happens to its card: a card moved out of the griller's claim state by hand, reported `blocked`, or found as a stale claim keeps its grill, and resumes it when it comes back to `Intake`. Starting a grill over means deleting its directory, as restarting a builder on fresh code means deleting its `agent/<card-key>` branch.
- After a machine restart the page is back only once the dispatcher restarts; without a dispatcher no run can resume the grill anyway.
