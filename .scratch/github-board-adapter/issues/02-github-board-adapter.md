# 02: The GitHub board adapter reads and writes cards

**What to build:** The dispatcher can work a GitHub Projects v2 board through the same `Board` contract as Linear. The adapter lists cards (issues only — draft items and pull requests never qualify), filtered by the watched states and the label gate; a card in `Ready` is only eligible when it has no assignee and no `Driver` value. It moves a card by its Status option name, comments on the issue with the agent-role signature, exposes the board's states for startup validation, and — when the dispatcher claims a card — sets the issue assignee (the token owner) and writes the `Driver` field with the rule's model name. GraphQL errors surface instead of failing silently.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `states()` returns the project's Status option names
- [ ] Card listings respect states + label gate, exclude drafts and pull requests, apply the no-assignee/no-Driver condition on `Ready`, and follow pagination
- [ ] Moving a card resolves the state name to the Status option id; unknown states are refused
- [ ] Comments reach the issue and carry the `[agent:<role>]` signature
- [ ] Claiming a card sets the assignee and the `Driver` field alongside the move
- [ ] GraphQL errors are surfaced with the server's message
