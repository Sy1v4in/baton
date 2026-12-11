# 01: Runs carry their branch and base; the `spec` label is gone

**What to build:** Prefactor for the spec task graph (ADR 0009). A run is told which branch it works on and which ref a new branch forks from, instead of the runner deriving `agent/<card-key>` and `origin/<BASE_BRANCH>` from the card. Every builder run still gets `agent/<card-key>` from the fetched base, so standalone cards behave exactly as today. At the same time, the label-driven workflow goes: `promptByLabel`, the `spec` prompt and `/implement-spec` (builder manifest and skills pool) are removed, and every card a builder takes drives `/implement`. A card labelled `spec` is now built like any standalone card. Its sub-cards are handled by later tickets. The README's description of the `spec`/`task` labels is rewritten. Spec: `docs/specs/spec-task-graph.md` ("Runs carry their branch and their base", "Prompts and skills follow the role, not a label").

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A run's branch and fork base come from the job the dispatcher hands the runner; the run records name that branch
- [ ] A builder run on a standalone card still works on `agent/<card-key>` forked from the fetched base (regression test)
- [ ] A card labelled `spec` or `task` runs the single builder prompt driving `/implement`; no rule carries per-label prompts any more
- [ ] `/implement-spec` is no longer in the builder manifest nor in the skills pool
- [ ] README no longer describes the `spec`/`task` label workflow
