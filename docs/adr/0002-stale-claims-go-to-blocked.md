# Stale claims go to Blocked, never re-run

A card found in a claim state (`In Progress`) with no live agent behind it — after a dispatcher crash or a failed board update — is commented and moved to `Blocked`, not re-dispatched. The original design moved such cards back to their trigger state and re-ran the agent on the next tick; on GitHub the claim leaves ownership markers (assignee, Driver) that make silent re-processing wrong, and a re-run duplicates whatever the dead run already committed to `agent/<card-key>`.

The only path back into an agent is deliberate: a human moves the card to `Ready` again. Trade-off accepted: a crash can leave cards in `Blocked` that a self-healing design would have retried automatically; visibility and no-silent-duplicate-work win.

Update: the close of a run now removes the ownership markers, whatever its outcome (they mean "a run holds this card", and the attribution keeps who did each role's work). The decision stands on its other ground: `Blocked` is no trigger state, so leaving it still takes a human move, and a re-run would still duplicate the dead run's commits. The builder's trigger is now `Next`; `Ready` holds specified cards waiting to be switched on.
