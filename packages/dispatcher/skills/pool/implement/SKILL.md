---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
---

Implement the work described by the user in the spec or tickets.

The host dispatcher has already claimed this card (assignee, in-progress state, driver) and opens the pull request when you finish: do not touch the tracker and do not push. Your work lives on the current branch.

Use /tdd where possible, at pre-agreed seams.

Run typechecking regularly, single test files regularly, and the full test suite once at the end.

Once done, use /code-review to review the work.

Commit your work to the current branch.

Report done with a summary of the work; the host pushes the current branch and opens the pull request.
