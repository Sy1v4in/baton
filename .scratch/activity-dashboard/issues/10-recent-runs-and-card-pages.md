# 10: Recent runs and card pages

**What to build:** The operator can see what happened while they were away and the whole history of a card. The server lists run summaries, newest first, optionally for one card (`GET /api/runs`, filtered by repository and card key). The home page ends with a recent-runs table (run, card, agent, run outcome, start, duration, pull request), and `/cards/<owner>/<repo>/<card-key>` lists the card's runs, newest first, with a link back to the board. Every run, card and verdict links to its page. Layout from prototype variant A (branch `prototype/dashboard-ui`). Spec: "Dashboard server", "SPA".

**Blocked by:** 04

**Status:** done (merged into `feat/activity-dashboard`)

- [x] `GET /api/runs` returns run summaries newest first, and only the card's runs when filtered
- [ ] The recent-runs table shows every column and links to each run and card — unverified: typechecked and built; API tested; not exercised in a browser
- [x] The card page lists the card's runs newest first and links to the board when the card has a URL
- [x] A card with no recorded run shows an empty state instead of an error
- [x] API tests cover ordering and filtering
