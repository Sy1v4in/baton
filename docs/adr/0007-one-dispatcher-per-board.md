# One dispatcher per board; a team shares a central dispatcher

A board is watched by at most one dispatcher. A dispatcher may watch several boards, and a board may gather cards from several repositories, but two dispatchers never share a board. Each dispatcher writes one dispatcher status per board it watches, and refuses at startup a board whose status is fresh and was written by another process. When the team adopts the dispatcher, it runs as one central, hosted instance, which also guarantees everyone dispatches with the same version and the same rules.

We considered a decentralised model, each teammate running their own dispatcher against the shared board, and rejected it because the dispatcher assumes it is the only writer:

- **The claim is not atomic.** Neither GitHub Projects nor (as far as we know) Linear offers a conditional update, so two dispatchers on the same tick both claim the same card. Writing the Driver then reading it back narrows the race without closing it.
- **Stale claims would turn destructive.** A card in a claim state with no local agent is a stale claim; another dispatcher's live run would be moved to `Blocked` on the first tick. Stale claims would have to be scoped to their owner.
- **A remote dispatcher's death would go unnoticed.** Cleaning up its claims needs a lease (a heartbeat on the board or in shared records) that other dispatchers watch.

Single-writer also keeps run ids simple: `<owner>/<repo>/<card-key>/<n>` counts the runs already recorded for the card, which is only safe with one writer per board.

Consequences: the startup guard only sees dispatchers on the same machine until the dispatcher records are shared; a teammate's dispatcher on the same board is still an operator error, as before. Revisiting this means designing the claim protocol, owner-scoped stale claims and the lease together.
