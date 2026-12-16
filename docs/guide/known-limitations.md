# Known limitations

- **The gateway × harness matrix is covered by unit tests only.** No combination has been checked in a real run since `MODEL_GATEWAY` was introduced; for pi, the model is qualified as `anthropic/<model>` or `openrouter/<model>` according to its CLI docs.
- **Cloud mode is untested.** The internal LiteLLM gateway is probably not reachable from E2B, the repository's code goes to a third party, and publishing (push and pull request) cannot happen from the host since the code lives in the E2B sandbox: keep it for authorized repositories, and use the local sandbox. In the cloud, only `claude` is supported (an `agent:cloud` card under a `pi` rule stays in its trigger state, ignored, unclaimed).
- **`codex` (and other) harnesses are not wired.** `SKILL.md` skills are portable to pi, but codex needs a dedicated prompt (its skills are invoked by name, not as `/slash`) and a front-matter normalization: a documented limitation, not a silent failure.
- **One dispatcher per board.** Two instances on the same board would fight over the cards; a second instance on the same machine refuses to start (ADR 0007), but nothing guards across machines.
- **Single identity.** With a personal Linear key or a personal GitHub token, everything shows up under its owner's name; comments are prefixed with `[agent:<role>]` and the GitHub assignee is the token's owner.
