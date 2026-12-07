# Host pushes and opens the PR, not the sandboxed agent

The dispatcher's `Board` adapter for GitHub Projects v2 handles the pull, the status moves and the comments; when a builder agent reports `done`, the dispatcher host pushes the agent's branch (from the Sandcastle worktree under `REPO_PATH/.sandcastle/`) and creates the pull request before moving the card to `In Review`.

The alternative — letting the agent run `git push` and `gh pr create` inside the sandbox — would forward a GitHub credential into the sandbox, contradicting the documented principle that agents never see board or GitHub tokens, and would recreate the HOME-isolation pain already noted for model auth. Host-side publishing also guarantees "card in `In Review` ⇒ pull request exists" by construction. Consequence: push/PR works only for the local (Seatbelt) sandbox, whose worktrees live on the host; the cloud (E2B) sandbox keeps its "untested" status.
