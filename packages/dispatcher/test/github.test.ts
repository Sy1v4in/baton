import { describe, expect, it } from "vitest";
import { GitHubBoard } from "../src/boards/github.ts";

type Call = { query: string; variables: Record<string, unknown>; authorization: string | null };

/** Fakes the GitHub GraphQL endpoint: answers each operation by name and records what was sent. */
function fakeGitHub(answers: Record<string, unknown[]>) {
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
    board: new GitHubBoard({ token: "ghp_test", owner: "Sy1v4in", repo: "psst", projectNumber: 1, fetch }),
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

  it("lists only labelled issue cards of the repo in the watched states, filtering owned Ready cards and following every page", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [
        itemsPage(
          [
            issueItem({ number: 7 }),
            issueItem({ number: 8, status: "In progress", assignees: ["Sy1v4in"], driver: "sonnet" }),
            issueItem({ number: 9, assignees: ["Sy1v4in"] }),
            issueItem({ number: 10, driver: "sonnet" }),
            issueItem({ number: 11, labels: [] }),
            issueItem({ number: 12, repo: "other/owner" }),
            issueItem({ number: 13, kind: null }),
            issueItem({ number: 14, kind: "PullRequest" }),
          ],
          true,
          "cursor-1",
        ),
        itemsPage([issueItem({ number: 15 })]),
      ],
    });

    const cards = await board.listCards({ states: ["Ready", "In progress"], label: "ready-for-agent" });

    expect(cards.map((card) => card.key)).toEqual(["7", "8", "15"]);
    expect(cards[0]).toMatchObject({
      id: "issue-7",
      key: "7",
      title: "Build the thing",
      description: "Details",
      state: "Ready",
      labels: ["ready-for-agent"],
      url: "https://github.com/Sy1v4in/psst/issues/7",
      repository: "Sy1v4in/psst",
    });
    expect(calls[0]?.variables).toEqual({ login: "Sy1v4in", number: 1, cursor: null });
    expect(calls[1]?.variables.cursor).toBe("cursor-1");
  });

  it("moves a card by resolving the state name to the Status option id, fetching the project once", async () => {
    const ok = { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item-7" } } } };
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields, projectFields],
      ListItems: [itemsPage([issueItem({ number: 7 })]), itemsPage([issueItem({ number: 7 })])],
      UpdateItem: [ok],
    });
    await board.listCards({ states: ["Ready"] });
    await board.moveCard("issue-7", "In progress");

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
    await board.listCards({ states: ["Ready"] });

    await expect(board.moveCard("issue-7", "Shipped")).rejects.toThrow('no state "Shipped"');
    expect(calls.some((call) => call.query.includes("UpdateItem"))).toBe(false);
  });

  it("signs comments with the agent role, since every write appears as the token's owner", async () => {
    const { board, calls } = fakeGitHub({
      ProjectFields: [projectFields],
      ListItems: [itemsPage([issueItem({ number: 7 })])],
      CommentOnIssue: [{ data: { addComment: { subject: { id: "issue-7" } } } }],
    });
    await board.listCards({ states: ["Ready"] });

    await board.comment("issue-7", "All tests pass.", "builder");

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
    await board.listCards({ states: ["Ready"] });

    await board.claim("issue-7", "sonnet");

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

  it("applies the unowned predicate only in the configured trigger state", async () => {
    const { fetch } = fakeGitHub({ ProjectFields: [projectFields], ListItems: [itemsPage([issueItem({ number: 7, status: "Backlog", assignees: ["Sy1v4in"] })])] });
    const board = new GitHubBoard({
      token: "ghp_test",
      owner: "Sy1v4in",
      repo: "psst",
      projectNumber: 1,
      triggerState: "Backlog",
      fetch,
    });

    const cards = await board.listCards({ states: ["Backlog"], label: "ready-for-agent" });

    expect(cards).toEqual([]);
  });

  it("surfaces GraphQL errors", async () => {
    const { board } = fakeGitHub({ ListItems: [{ errors: [{ message: "Authentication required" }] }] });

    await expect(board.listCards({ states: ["Ready"] })).rejects.toThrow("Authentication required");
  });
});
