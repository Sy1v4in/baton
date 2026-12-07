# Spec: versioned per-role skills for sandboxed agents

Status: accepted (grilled with the user)

## Problem Statement

The sandboxed agents currently receive a single generic prompt (`prompts/builder.md`) and nothing else — they cannot invoke the ask-matt skills (`/implement`, `/implement-spec`, `/tdd`, `/code-review`…) that the team uses interactively. The user wants those skills available inside the sandbox, but **owned by this repository**: versioned, per agent role, and deliberately adapted — not copied from whatever the host happens to have installed.

## Solution

The repo vendors a **skills pool** under `skills/pool/<name>/` — one canonical, adapted copy of each skill (Claude Code `SKILL.md` format: a folder per skill). A **manifest per agent role** (`skills/<role>.json`) is an explicit allowlist of skill names, so a `builder` agent gets exactly `/implement`, `/implement-spec` and their dependencies, never the whole pool. When the dispatcher starts a run for a rule, the runner **stages** the manifest-listed skills into the sandbox's private Claude Code skills home (read-only mount from the repo for the local sandbox) and the delegating prompts hand the card content inline, skipping every tracker step the host already performs.

## User Stories

1. As a user, I want the skills mounted in the sandbox to live in this repository, versioned with the code, so that a deployment does not depend on the host's skill installation.
2. As a user, I want each agent role to expose only the skills its manifest lists, so that a builder cannot reach conversational or review-only skills it should not use.
3. As a user, I want the vendored `/implement` and `/implement-spec` to be tracker-neutral — no claim, comment, push, PR or close — so that the host keeps owning the board and the pull request (ADR 0001).
4. As a user, I want a `spec`-labelled card's agent to follow the `/implement-spec` workflow on the provided spec, and a `task`-labelled one to follow `/implement`, selected from the card's labels.
5. As a user, I want the agent to report which branch holds its work (its own integration branch for a spec), so that the host pushes and opens the PR against the right ref.
6. As a user, I want the `griller` and `reviewer` role manifests and skills vendored and ready, without any dispatch rule yet, so that adding those agents later is pure config.
7. As a user, I want the original skill authorship credited in the README.

## Implementation Decisions

- **Pool + manifest, not duplicated trees.** Each skill lives once under `skills/pool/<name>/`; `skills/<role>.json` lists the names that role's sandbox gets. Shared skills (`code-review`, `codebase-design`) are mounted by several roles without duplication.
- **Adapted copies.** The vendored `implement` / `implement-spec` omit the tracker steps (claiming, commenting, closing, opening the PR) and instruct the agent to report a final branch. Attribution to the original author stays visible in the repo.
- **Role wiring.** A `Rule` resolves its manifest through its role (`builder` → `skills/builder.json`); the runner stages the listed pool dirs into the sandbox's Claude Code skills home (`$HOME/.claude/skills`) — a read-only mount for the local (Seatbelt) sandbox. Cloud (E2B) stays a documented limitation.
- **Label-driven workflow.** The rule maps card labels to delegating prompts (`spec` → `/implement-spec`, `task` → `/implement`); the prompts embed the card's title/description inline and order the tracker steps skipped.
- **Branch reported by the agent.** The agent result schema gains an optional `branch`; when present the publisher pushes and opens the PR for that branch instead of the default `agent/<card-key>` (a spec's work lives on an integration branch).
- **This iteration ships `builder` active** (`spec`/`task` labels); `griller` and `reviewer` manifests plus their vendored skills are present but not referenced by any rule yet.

## Testing Decisions

- **Seams:** the runner's skill staging (a fixture pool directory resolved per rule, asserting the staged set), the config resolution of manifests, the result-schema branch override, and the prompt-by-label selection — each tested at its public interface, per the repo's existing patterns (fake runner/board, stub fetch).
- **Not unit-tested:** the actual Claude Code skill discovery inside a seatbelt sandbox (verified once manually during wiring).

## Out of Scope

- Dispatch rules for `griller` / `reviewer` agents.
- Webhook or push-based triggers.
- E2B cloud skill injection.
- Changing the Linear workflow (its prompt stays untouched).

## Further Notes

- Skill sources today: `~/.agents/skills` and `~/.pi/agent/skills` (ask-matt ecosystem). Vendoring pins them in-repo; re-vendoring is a deliberate manual step.
- The builder prompt change and the branch-reporting contract extend the previous GitHub board adapter work.
