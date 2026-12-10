# Publishing follows the repository host, not the board

The dispatcher publishes finished work (pushes the agent branch, opens the pull request, ADR 0001) on the host of the checkout's `origin` remote, whatever board the card came from. Before, only the GitHub board published: a Linear card whose code lives on GitHub ended `done` with its branch left on the host, because the publisher was built from the board's settings. The board and the code host are two systems: a card's state lives on the first, its branch and pull request on the second.

The branch is pushed to `origin`, so the pull request is opened on the repository `origin` names; the board's own repository settings play no part. Only `github.com` publishes today, with `GITHUB_TOKEN`. A missing token or another host publishes nothing and the startup log says so, rather than failing startup: existing Linear deployments keep working, and setting the token turns pull requests on.

What stays with the board is how the pull request names the card so the board links the two: `Part of #12` on GitHub, `Part of MEN-123` on Linear ("part of" is a non-closing magic word for both, per https://linear.app/docs/github). On Linear the `agent/MEN-123` branch already links the pull request, and Linear's workflow automations may move the issue when it opens; the dispatcher moves the card to its success state right after publishing.
