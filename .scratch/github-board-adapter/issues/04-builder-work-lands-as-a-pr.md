# 04: The builder's work lands as a pull request

**What to build:** When a builder reports `done`, the dispatcher host pushes the agent's branch to the repository's existing remote and opens a pull request — titled after the card, body from the card description plus a "Part of #<number>" reference (never auto-closing the issue) — then returns the pull request url for the comment. Transient push or API failures are retried with bounded backoff; when retries are exhausted the failure surfaces to the dispatcher, which moves the card to `Blocked`. No GitHub credential enters the sandbox: the publisher runs host-side only.

**Blocked by:** 02 (the shared GraphQL request helper), 03 (the publisher contract the dispatcher invokes)

**Status:** ready-for-agent

- [ ] A successful publish pushes the branch and opens the pull request with the right title, body and "Part of #N" reference, then returns its url
- [ ] The push reuses the repository's existing remote and never embeds credentials in the request
- [ ] Failures are retried a bounded number of times with backoff; exhaustion rejects with a clear error usable by the dispatcher
- [ ] The publisher is host-side only: no token is ever offered to the sandbox
