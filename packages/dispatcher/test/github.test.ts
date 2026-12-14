import { describe, expect, it } from "vitest";
import type { CardId } from "../src/board.ts";
import { GitHubBoard } from "../src/boards/github.ts";
import type { NeedLabels } from "../src/boards/labels.ts";

type Call = { query: string; variables: Record<string, unknown>; authorization: string | null };

/** Test ids are plain strings; branded where a card id is expected. */
function cardId(id: string): CardId {
  return id as CardId;
}

/** Fakes the GitHub GraphQL endpoint: answers each operation by name and records what was sent. */
function fakeGitHub(answers: Record<string, unknown[]>, labels: NeedLabels = { delegated: "ready-for-agent", autopilot: "autopilot", cloud: "agent:cloud" }) {
  const calls: Call[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ query, variables, authorization: new Headers(init?.headers).get("Authorization") });
    const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "";
    const answer = answers[operation]?.shift();
    if (answer === undefined) throw new Error(`Unexpected operation ${operation}`);
    return new Response(JSON.stringify(answer), { status: 200 });
  };
  return {
    calls,
    fetch,
    board: new GitHubBoard({ token: "ghp_test", owner: "Sy1v4in", repo: "psst", projectNumber: 1, labels, fetch }),
  };
}

const projectFields = {
  data: {
    user: {
      projectV2: {
        id: "PVT_kwHOAArp6s4Bu-ox",
        fields: {
          nodes: [
            {
              name: "Status",
              id: "PVTSSF_lAHOAArp6s4Bu-oxzhtAmx8",
              options: [
                { id: "f75ad846", name: "Backlog" },
                { id: "61e4505c", name: "Ready" },
                { id: "47fc9ee4", name: "In progress" },
                { id: "e950a857", name: "Blocked" },
                { id: "df73e18b", name: "In review" },
                { id: "98236657", name: "Done" },
              ],
            },
            { name: "Driver", id: "PVTF_lAHOAArp6s4Bu-oxzhtAyes" },
            { name: "Built by", id: "PVTF_builtby" },
          ],
        },
      },
    },
  },
};

const viewer = { data: { viewer: { id: "U_owner", login: "Sy1v4in" } } };

function issueItem(overrides: {
  number?: number;
  title?: string;
  body?: string | null;
  labels?: string[];
  assignees?: string[];
  blockedBy?: { id: string; number: number }[];
  parent?: { id: string; number: number; labels?: string[] } | null;
  subIssues?: { id: string; number: number }[];
  repo?: string;
  status?: string | null;
  driver?: string | null;
  kind?: "Issue" | "PullRequest" | null;
} = {}) {
  const {
    number = 7,
    title = "Build the thing",
    body = "Details",
    labels = ["ready-for-agent"],
    assignees = [],
    blockedBy = [],
    parent = null,
    subIssues = [],
    repo = "Sy1v4in/psst",
    status = "Ready",
    driver = null,
    kind = "Issue",
  } = overrides;
  const content =
    kind === null
      ? null
      : {
          __typename: kind,
          id: `issue-${number}`,
          number,
          title,
          body,
          url: `https://github.com/Sy1v4in/psst/issues/${number}`,
          labels: { nodes: labels.map((name) => ({ name })) },
          assignees: { nodes: assignees.map((login) => ({ login })) },
          repository: { nameWithOwner: repo },
          blockedBy: { nodes: blockedBy },
          parent: parent && { id: parent.id, number: parent.number, labels: { nodes: (parent.labels ?? []).map((name) => ({ name })) } },
          subIssues: { nodes: subIssues },
        };
  return {
    id: `item-${number}`,
    content,
    status: status === null ? null : { name: status },
    driver: driver === null ? null : { text: driver },
  };
}

function itemsPage(items: unknown[], hasNextPage = false, endCursor: string | null = null) {
  return { data: { user: { projectV2: { items: { nodes: items, pageInfo: { hasNextPage, endCursor } } } } } };
}

describe("GitHubBoard", () => {
  it("lists the Status options as the board's states", async () => {
    const { board, calls } = fakeGitHub({ ProjectFields: [projectFields] });

    const states = await board.states();

    expect(states).toEqual(["Backlog", "Ready", "In progress", "Blocked", "In review", "Done"]);
    expect(calls[0]?.authorization).toBe("Bearer ghp_test");
    expect(calls[0]?.variables).toEqual({ login: "Sy1v4in", number: 1 });
  });

  it("lists the delegated issue cards of the repo in the watched states, following every page", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage(
          [
            issueItem({ number: 7 }),
            issueItem({ number: 8, status: "In progress", assignees: ["Sy1v4in"], driver: "sonnet" }),
            issueItem({ number: 13, kind: null }),
            issueItem({ number: 14, kind: "PullRequest" }),
            issueItem({ number: 16, status: "Done" }),
          ],
          true,
          "cursor-1",
        ),
        itemsPage([issueItem({ number: 15 })]),
      ],
    });

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In progress"] });

    expect(cards.map((card) => card.key)).toEqual(["7", "8", "15"]);
    expect(ignored).toEqual([]);
    expect(cards[0]).toMatchObject({
      id: "issue-7",
      key: "7",
      title: "Build the thing",
      description: "Details",
      state: "Ready",
      delegated: true,
      url: "https://github.com/Sy1v4in/psst/issues/7",
      repository: "Sy1v4in/psst",
    });
    expect(calls[0]?.variables).toEqual({ login: "Sy1v4in", number: 1, cursor: null });
    expect(calls[1]?.variables.cursor).toBe("cursor-1");
  });

  it("reports every trigger-state card that fails the dispatch predicate as ignored, with the condition it misses", async () => {
    const { board } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          issueItem({ number: 9, assignees: ["Sy1v4in"] }),
          issueItem({ number: 10, driver: "sonnet@claude" }),
          issueItem({ number: 11, labels: [] }),
          issueItem({ number: 12, repo: "other/owner" }),
          issueItem({ number: 17, assignees: ["Sy1v4in"], driver: "sonnet@claude" }),
        ]),
      ],
    });

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In progress"] });

    expect(cards).toEqual([]);
    expect(ignored.map((card) => [card.key, card.reason])).toEqual([
      ["9", "assignee present"],
      ["10", "Driver present"],
      ["11", "not delegated"],
      ["12", "unwatched repository"],
      // A claim left behind names the dispatcher's own marker.
      ["17", "Driver present"],
    ]);
    expect(ignored[0]).toMatchObject({ id: "issue-9", key: "9", title: "Build the thing", state: "Ready", repository: "Sy1v4in/psst" });
    expect(ignored[3]).toMatchObject({ key: "12", repository: "other/owner" });
  });

  it("keeps returning only the delegated cards of the repo in claim states, owned or not", async () => {
    const { board } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          issueItem({ number: 8, status: "In progress", assignees: ["Sy1v4in"], driver: "sonnet@claude" }),
          issueItem({ number: 11, status: "In progress", labels: [] }),
          issueItem({ number: 12, status: "In progress", repo: "other/owner" }),
        ]),
      ],
    });

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In progress"] });

    expect(cards.map((card) => card.key)).toEqual(["8"]);
    expect(ignored).toEqual([]);
  });

  it("reports where each running card went once it no longer qualifies, whatever its state", async () => {
    const { board } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          issueItem({ number: 7, status: "In progress" }),
          issueItem({ number: 8, status: "Done" }),
          issueItem({ number: 9, status: "In progress", labels: [] }),
          // Not running: a card in a state the dispatcher does not watch stays out of the listing.
          issueItem({ number: 10, status: "Done" }),
        ]),
      ],
    });

    const { cards, departed } = await board.listCards({
      triggerStates: ["Ready"],
      claimStates: ["In progress"],
      running: ["issue-7", "issue-8", "issue-9"].map(cardId),
    });

    expect(cards.map((card) => card.key)).toEqual(["7"]);
    expect(departed.map((card) => [card.key, card.state, card.delegated])).toEqual([
      ["8", "Done", true],
      ["9", "In progress", false],
    ]);
  });

  it("applies the dispatch predicate in every trigger state it is given", async () => {
    const { board } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          issueItem({ number: 7, status: "Ready", assignees: ["Sy1v4in"] }),
          issueItem({ number: 8, status: "In review", driver: "sonnet@claude" }),
          issueItem({ number: 9, status: "In review" }),
        ]),
      ],
    });

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready", "In review"], claimStates: [] });

    expect(cards.map((card) => card.key)).toEqual(["9"]);
    expect(ignored.map((card) => [card.key, card.reason])).toEqual([
      ["7", "assignee present"],
      ["8", "Driver present"],
    ]);
  });

  it("moves a card by resolving the state name to the Status option id, fetching the project once", async () => {
    const ok = { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item-7" } } } };
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields, projectFields],
      ListItems: [itemsPage([issueItem({ number: 7 })]), itemsPage([issueItem({ number: 7 })])],
      UpdateItem: [ok],
    });
    await board.listCards({ triggerStates: ["Ready"], claimStates: [] });
    await board.moveCard(cardId("issue-7"), "In progress");

    const move = calls.find((call) => call.query.includes("UpdateItem"));
    expect(move?.variables).toEqual({
      projectId: "PVT_kwHOAArp6s4Bu-ox",
      itemId: "item-7",
      fieldId: "PVTSSF_lAHOAArp6s4Bu-oxzhtAmx8",
      optionId: "47fc9ee4",
    });
    expect(calls.filter((call) => call.query.includes("ProjectFields"))).toHaveLength(1);
  });

  it("refuses to move a card to a state the project does not have", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [itemsPage([issueItem({ number: 7 })])],
    });
    await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    await expect(board.moveCard(cardId("issue-7"), "Shipped")).rejects.toThrow('no state "Shipped"');
    expect(calls.some((call) => call.query.includes("UpdateItem"))).toBe(false);
  });

  it("signs comments with the agent role, since every write appears as the token's owner", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [itemsPage([issueItem({ number: 7 })])],
      CommentOnIssue: [{ data: { addComment: { subject: { id: "issue-7" } } } }],
    });
    await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    await board.comment(cardId("issue-7"), "All tests pass.", "builder");

    const comment = calls.find((call) => call.query.includes("CommentOnIssue"));
    expect(comment?.variables).toEqual({ issueId: "issue-7", body: "**[agent:builder]**\n\nAll tests pass." });
  });

  it("claims a card by assigning the token owner and writing the Driver field", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [itemsPage([issueItem({ number: 7 })])],
      Viewer: [viewer],
      AddAssignees: [{ data: { addAssigneesToAssignable: { assignable: { assignees: { totalCount: 1 } } } } }],
      SetDriver: [{ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item-7" } } } }],
    });
    await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    await board.claim(cardId("issue-7"), "sonnet");

    const assign = calls.find((call) => call.query.includes("AddAssignees"));
    expect(assign?.variables).toEqual({ issueId: "issue-7", userIds: ["U_owner"] });
    const driver = calls.find((call) => call.query.includes("SetDriver"));
    expect(driver?.variables).toEqual({
      projectId: "PVT_kwHOAArp6s4Bu-ox",
      itemId: "item-7",
      fieldId: "PVTF_lAHOAArp6s4Bu-oxzhtAyes",
      text: "sonnet",
    });
  });

  it("attributes a role's work by writing its own project field", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [itemsPage([issueItem({ number: 7 })])],
      SetDriver: [{ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item-7" } } } }],
    });
    await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    await board.attribute(cardId("issue-7"), "builder", "sonnet@claude");

    expect(calls.find((call) => call.query.includes("SetDriver"))?.variables).toEqual({
      projectId: "PVT_kwHOAArp6s4Bu-ox",
      itemId: "item-7",
      fieldId: "PVTF_builtby",
      text: "sonnet@claude",
    });
  });

  it("releases a card by removing only the token owner and emptying the Driver field", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [itemsPage([issueItem({ number: 7, assignees: ["Sy1v4in", "human"], driver: "sonnet" })])],
      Viewer: [viewer],
      RemoveAssignees: [{ data: { removeAssigneesFromAssignable: { assignable: { assignees: { totalCount: 1 } } } } }],
      ClearDriver: [{ data: { clearProjectV2ItemFieldValue: { projectV2Item: { id: "item-7" } } } }],
    });
    await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    await board.release(cardId("issue-7"));

    expect(calls.find((call) => call.query.includes("RemoveAssignees"))?.variables).toEqual({ issueId: "issue-7", userIds: ["U_owner"] });
    expect(calls.find((call) => call.query.includes("ClearDriver"))?.variables).toEqual({
      projectId: "PVT_kwHOAArp6s4Bu-ox",
      itemId: "item-7",
      fieldId: "PVTF_lAHOAArp6s4Bu-oxzhtAyes",
    });
  });

  it("reports a card's blockers with the state its book of issues holds on the project", async () => {
    const { board } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          // Issue 2 blocks issue 7; both are items on the project, each in its own state.
          issueItem({ number: 7, blockedBy: [{ id: "issue-2", number: 2 }] }),
          issueItem({ number: 2, status: "Ready" }),
          // A blocker the project does not hold (issue not on the board) is reported without a state.
          issueItem({ number: 8, blockedBy: [{ id: "issue-99", number: 99 }] }),
        ]),
      ],
    });

    const { cards } = await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    expect(cards.find((card) => card.key === "7")?.blockedBy).toEqual([{ key: "2", state: "Ready" }]);
    expect(cards.find((card) => card.key === "8")?.blockedBy).toEqual([{ key: "99", state: "" }]);
    expect(cards.find((card) => card.key === "2")?.blockedBy).toEqual([]);
  });

  it("reports its parent spec and whether it has sub-cards, staged by the project's Status", async () => {
    const { board } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          // Issue 3 is a sub-card of issue 1; issue 1 has sub-issues 3 and 4.
          issueItem({ number: 3, parent: { id: "issue-1", number: 1 } }),
          issueItem({ number: 1, status: "In progress", subIssues: [{ id: "issue-3", number: 3 }, { id: "issue-4", number: 4 }] }),
          issueItem({ number: 4, status: "Done" }),
        ]),
      ],
    });

    const { cards } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In progress"] });

    expect(cards.find((card) => card.key === "3")).toMatchObject({
      parent: { id: "issue-1", key: "1", state: "In progress" },
      hasSubCards: false,
    });
    expect(cards.find((card) => card.key === "1")).toMatchObject({ parent: undefined, hasSubCards: true });
  });

  it("moves a card the listing did not watch, a spec in Backlog claimed through one of its sub-cards", async () => {
    const ok = { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item-1" } } } };
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          issueItem({ number: 3, status: "Ready", parent: { id: "issue-1", number: 1 } }),
          issueItem({ number: 1, status: "Backlog", subIssues: [{ id: "issue-3", number: 3 }] }),
        ]),
      ],
      UpdateItem: [ok],
    });
    await board.listCards({ triggerStates: ["Ready"], claimStates: ["In progress"] });

    await board.moveCard(cardId("issue-1"), "In progress");

    const move = calls.find((call) => call.query.includes("UpdateItem"));
    expect(move?.variables).toMatchObject({ itemId: "item-1", optionId: "47fc9ee4" });
  });

  it("moves a sub-card its spec's sub-cards read reported, a Backlog sub-card autopilot promotes", async () => {
    const ok = { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item-4" } } } };
    const subIssue = {
      id: "issue-4",
      number: 4,
      title: "Build the other thing",
      body: "Details",
      url: "https://github.com/Sy1v4in/psst/issues/4",
      labels: { nodes: [{ name: "ready-for-agent" }] },
      assignees: { nodes: [] },
      repository: { nameWithOwner: "Sy1v4in/psst" },
      blockedBy: { nodes: [] },
      parent: { id: "issue-1", number: 1, labels: { nodes: [] } },
      subIssues: { nodes: [] },
    };
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [itemsPage([issueItem({ number: 1, status: "In progress" }), issueItem({ number: 4, status: "Backlog" })])],
      SubCards: [{ data: { node: { subIssues: { nodes: [subIssue], pageInfo: { hasNextPage: false, endCursor: null } } } } }],
      UpdateItem: [ok],
    });

    const [sub] = await board.subCards(cardId("issue-1"));
    await board.moveCard(sub!.id, "Ready");

    const move = calls.find((call) => call.query.includes("UpdateItem"));
    expect(move?.variables).toMatchObject({ itemId: "item-4", optionId: "61e4505c" });
  });

  it("returns a spec's sub-issues in every state as its sub-cards, whatever their labels", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage([
          issueItem({ number: 1, status: "In progress" }),
          issueItem({ number: 3, status: "Ready" }),
          issueItem({ number: 4, status: "Done" }),
        ]),
      ],
      SubCards: [
        {
          data: {
            node: {
              subIssues: {
                nodes: [
                  {
                    id: "issue-3",
                    number: 3,
                    title: "Build the thing",
                    body: "Details",
                    url: "https://github.com/Sy1v4in/psst/issues/3",
                    labels: { nodes: [{ name: "ready-for-agent" }] },
                    assignees: { nodes: [] },
                    repository: { nameWithOwner: "Sy1v4in/psst" },
                    blockedBy: { nodes: [] },
                    parent: { id: "issue-1", number: 1, labels: { nodes: [] } },
                    subIssues: { nodes: [] },
                  },
                  {
                    id: "issue-4",
                    number: 4,
                    title: "Build the other thing",
                    body: "Details",
                    url: "https://github.com/Sy1v4in/psst/issues/4",
                    labels: { nodes: [] },
                    assignees: { nodes: [] },
                    repository: { nameWithOwner: "Sy1v4in/psst" },
                    blockedBy: { nodes: [] },
                    parent: { id: "issue-1", number: 1, labels: { nodes: [] } },
                    subIssues: { nodes: [] },
                  },
                ],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        },
      ],
    });

    const subCards = await board.subCards(cardId("issue-1"));

    expect(subCards.map((card) => [card.key, card.state, card.delegated, card.parent?.key])).toEqual([
      ["3", "Ready", true, "1"],
      ["4", "Done", false, "1"],
    ]);
    expect(calls.some((call) => call.query.includes("SubCards"))).toBe(true);
  });

  it("says what a card and its parent spec need, read from the labels the board is configured with", async () => {
    const labels = { delegated: "agents", autopilot: "chain", cloud: "remote" };
    const { board, calls } = fakeGitHub(
      {
        ProjectFields: [projectFields],
        ListItems: [
          itemsPage([
            issueItem({ number: 3, labels: ["agents", "remote"], parent: { id: "issue-1", number: 1, labels: ["agents", "chain"] } }),
            issueItem({ number: 5, labels: ["agents", "chain", "autopilot"], parent: { id: "issue-2", number: 2, labels: ["ready-for-agent", "autopilot"] } }),
            issueItem({ number: 6, labels: ["ready-for-agent", "agent:cloud"] }),
          ]),
        ],
      },
      labels,
    );

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    expect(cards.map((card) => [card.key, card.delegated, card.autopilot, card.target, card.parent])).toEqual([
      ["3", true, false, "cloud", { id: "issue-1", key: "1", state: "", delegated: true, autopilot: true }],
      ["5", true, true, "local", { id: "issue-2", key: "2", state: "", delegated: false, autopilot: false }],
    ]);
    expect(ignored.map((card) => [card.key, card.reason, card.delegated, card.target])).toEqual([["6", "not delegated", false, "local"]]);
    expect(calls.find((call) => call.query.includes("ListItems"))?.query).toMatch(/parent \{ id number labels\(/);
  });

  it("delegates every card when the board has no delegation label", async () => {
    const { board } = fakeGitHub(
      { ProjectFields: [projectFields], ListItems: [itemsPage([issueItem({ number: 7, labels: [], parent: { id: "issue-1", number: 1 } })])] },
      { autopilot: "autopilot", cloud: "agent:cloud" },
    );

    const { cards } = await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    expect(cards.map((card) => [card.key, card.delegated, card.parent?.delegated])).toEqual([["7", true, true]]);
  });

  it("surfaces GraphQL errors", async () => {
    const { board } = fakeGitHub({ ListItems: [{ errors: [{ message: "Authentication required" }] }] });

    await expect(board.listCards({ triggerStates: ["Ready"], claimStates: [] })).rejects.toThrow("Authentication required");
  });
});
