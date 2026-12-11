# Sandcastle stays behind the runner; a harness resolves its agent launch

Sandcastle is how the dispatcher starts an agent in an isolated sandbox, and nothing more: the rest of the project must not depend on it. Before this, it reached past the runner. Each harness built its own Sandcastle provider (`claudeCode`, `pi`), so the `Harness` seam (ADR 0003) returned a Sandcastle `AgentProvider`, and the records named their log after it (`sandcastle.log`, now `runner.log`). Replacing Sandcastle would have meant rewriting every harness.

Every module that imports `@ai-hero/sandcastle` now lives in `packages/dispatcher/src/sandcastle/`: the runner (`SandcastleRunner`, the `AgentRunner` adapter), the sandboxes (seatbelt, bwrap, e2b), and the translation of a harness's launch into a Sandcastle provider. A test fails when any other module imports it. ESLint's `no-restricted-imports` would say the same, but the repository has no linter, and one rule does not justify adding one.

This amends ADR 0003 in two places:

- **`prepare` returns the agent's launch as a value, in one phase.** The `agent(sandboxEnv)` callback is gone. It existed only because a harness could not know before the sandbox was created whether its config home would be exported (the cloud sandbox mounts no host path). The runner now tells it up front (`hostStaging`, a fact the sandbox target declares), so `prepare` resolves everything: the model id the CLI receives (pi's rewrite applied), the env the agent always gets (model access, model aliases), where its session store sits in the sandbox and where it is captured on the host, and harness-specific CLI options such as pi's `thinking`. Without host staging, a harness stages nothing, so a cloud run no longer copies skills it then drops. The env precedence is one rule, applied by the Sandcastle adapter: the launch's env wins over whatever the sandbox exports.
- **The launch is keyed by harness, and the runner side maps it.** `AgentLaunch` is a union with one variant per `HarnessName`. Only `src/sandcastle/agents.ts` turns it into `claudeCode(...)` or `pi(...)` and spells Sandcastle's option names (`sandboxProjectsDir` for Claude Code, `sandboxSessionsDir` for pi). An exhaustive switch makes a harness without a mapping a type error.

This is not the descriptor table ADR 0003 rejected. That table described mechanisms (extensions, seeds, bearer destination) that the runner then carried out, so each new mechanism cost a field plus a branch in the runner. A launch only holds already resolved values for the agent CLI: staging, model access and every other mechanism stay inside the harness's `prepare`. The rule that keeps it that way: a field enters `AgentLaunch` only when it is an option of the CLI Sandcastle starts, never how it was decided.

Rejected:

- **A dispatcher-owned `AgentRuntime` port between the runner and Sandcastle.** `AgentRunner` is already the runtime seam, with the Sandcastle adapter in production and a fake in the dispatcher's tests. A second port right under it would have only Sandcastle as a production adapter, and would mostly copy Sandcastle's types (its stream events one for one): indirection, not a seam. A remote or queued runtime (a pool of machines, a job queue) plugs in at `AgentRunner`.
- **The harness describing the whole agent process** (its command line, stdin, stream grammar, session file naming), with Sandcastle reduced to a sandbox and worktree executor. Every harness would then reuse any runtime unchanged, but we would rewrite what `claudeCode` and `pi` already do, own shell quoting (an injection surface) and lose the CLI fixes Sandcastle ships. This is the way out once a runtime without Sandcastle is actually needed.

Trade-offs accepted:

- A new Sandcastle option we want (say, Claude Code's `effort`) costs a field on its harness's launch variant and a line in the mapping: the cost of hiding the library.
- Two facts about Sandcastle still shape the harness seam. `parseRawLine` exists because Sandcastle types only `Bash`, `WebSearch`, `WebFetch` and `Agent`: if it starts typing file tools, the timeline shows them twice. And a harness's `sandboxes` encodes what the e2b template ships (Claude Code only), a fact about the runtime rather than the harness.
