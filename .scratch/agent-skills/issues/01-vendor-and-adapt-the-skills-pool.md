# 01: Vendor and adapt the skills pool, with a manifest per role

**What to build:** The repository owns one canonical, adapted copy of every skill in scope under `skills/pool/<name>/` (Claude Code skill directory per skill): the builder set (`implement`, `implement-spec`, `tdd`, `code-review`, `to-spec`, `to-tickets`, `codebase-design`, `prototype`, `handoff`, `wayfinder`, `pr`, `retro`), the griller set (`grill-me`, `grill-with-docs`, `grilling`, `domain-modeling`, `research`, `wait-what`) and the reviewer set (`code-review`, `codebase-design`, `domain-modeling`). The vendored `implement` and `implement-spec` are adapted: tracker-neutral (no claim, comment, push, PR or close — the host owns those, ADR 0001) and instructed to report the final branch. A manifest per role (`skills/builder.json`, `skills/griller.json`, `skills/reviewer.json`) lists each role's allowlist. The README credits the original author.

**Blocked by:** None (can start immediately)

**Status:** in-progress

- [ ] Every skill in the three scoped sets exists under the pool as a skill directory with its SKILL.md (and sibling files)
- [ ] `implement` and `implement-spec` are tracker-neutral and instruct the agent to report its final branch
- [ ] Role manifests exist for builder, griller and reviewer with the agreed allowlists
- [ ] README credits the original skill author
