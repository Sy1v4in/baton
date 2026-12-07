# 02: The runner exposes a rule's skills in the sandbox

**What to build:** Each rule resolves the skills its role's manifest lists, and the runner stages exactly those pool directories into the sandbox's private Claude Code skills home (a read-only mount for the local sandbox) — so a `builder` agent can invoke `/implement`, `/implement-spec`, `/tdd` and `/code-review` by name, and nothing outside its manifest.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A rule's skills come from its role's manifest; a missing manifest is a startup error
- [ ] The runner stages exactly the manifest-listed skills into the sandbox, nothing more
- [ ] Staging is covered by tests using a fixture pool; the local sandbox exposes the skills via a read-only mount
