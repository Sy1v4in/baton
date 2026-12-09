# The dashboard reads what the dispatcher writes

The activity dashboard is a separate, read-only process. The dispatcher is the only writer of a local data directory: one directory per run (metadata, live event journal, harness transcript) and a status snapshot rewritten every tick (timestamp, slots, verdicts on cards in trigger states, last poll failure). The dashboard serves pages from those files alone; it never talks to the dispatcher process.

The obvious design serves the dashboard from the dispatcher itself, reading its in-memory state and forwarding agent stream events directly. We rejected it because the dashboard would die with the dispatcher: a run link posted on a card would show nothing while the dispatcher is stopped, and the page could never report that the dispatcher is down. A separate reader keeps history browsable, turns liveness into the age of the snapshot, and is the seam the shared version needs: the dashboard is meant to become reachable by the whole team, and that only swaps the local directory for shared storage behind the same reader — the dispatcher keeps having no public URL.

Trade-offs accepted: two processes to run (a combined dev script launches both), and live agent activity arrives by tailing a file, about a second behind, instead of in-process.
