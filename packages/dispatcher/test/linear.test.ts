import { describe, expect, it } from "vitest";
import type { Repository } from "@baton/dispatcher-records";
import type { Board, CardId } from "../src/board.ts";
import type { NeedLabels } from "../src/boards/labels.ts";
import { LinearBoard } from "../src/boards/linear.ts";

type Call = { query: string; variables: Record<string, unknown>; authorization: string | null };

/** Test ids are plain strings; branded where a card id is expected. */
function cardId(id: string): CardId {
  return id as CardId;
}

/** Fakes the Linear GraphQL endpoint: answers each operation by name and records what was sent. */
function fakeLinear(answers: Record<string, unknown[]>, labels: NeedLabels = { delegated: "agent", autopilot: "autopilot", cloud: "agent:cloud" }) {
  const calls: Call[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ query, variables, authorization: new Headers(init?.headers).get("Authorization") });
    const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "";
    const answer = answers[operation]?.shift();
    if (answer === undefined) throw new Error(`Unexpected operation ${operation}`);
    return new Response(JSON.stringify(answer), { status: 200 });
  };
  return { calls, board: new LinearBoard({ apiKey: "lin_api_test", teamKey: "MEN", repository: "acme/menu" as Repository, labels, fetch }) };
}

const states = { data: { workflowStates: { nodes: [{ id: "s-ready", name: "Ready" }, { id: "s-progress", name: "In Progress" }] } } };

type IssueSpec = string | {
  identifier: string;
  state?: string;
  labels?: string[];
  blockedBy?: { identifier: string; state: string }[];
  parent?: { identifier: string; state: string; labels?: string[] };
  children?: string[];
};

function issuesPage(issues: IssueSpec[], hasNextPage: boolean, endCursor: string | null = null) {
  return {
    data: {
      issues: {
        nodes: issues.map((spec) => {
          const { identifier, state = "Ready", labels = ["agent"], blockedBy = [], parent, children = [] } =
            typeof spec === "string" ? { identifier: spec } : spec;
          return {
            id: `id-${identifier}`,
            identifier,
            title: `Title ${identifier}`,
            description: null,
            url: `https://linear.app/x/${identifier}`,
            state: { name: state },
            labels: { nodes: labels.map((name) => ({ name })) },
            // A card's blockers are the blocks relations pointing at it: the payload mirrors Linear's
            // inverseRelations connection, whose nodes name their source issue and relation type.
            inverseRelations: {
              nodes: blockedBy.map((blocker) => ({
                type: "blocks",
                issue: { id: `id-${blocker.identifier}`, identifier: blocker.identifier, state: { name: blocker.state } },
              })),
            },
            // The spec a card belongs to, with its state; a card's children make it a spec.
            parent: parent
              ? {
                  id: `id-${parent.identifier}`,
                  identifier: parent.identifier,
                  state: { name: parent.state },
                  labels: { nodes: (parent.labels ?? []).map((name) => ({ name })) },
                }
              : null,
            children: { nodes: children.map((identifier) => ({ id: `id-${identifier}` })) },
          };
        }),
        pageInfo: { hasNextPage, endCursor },
      },
    },
  };
}

describe("LinearBoard", () => {
  it("reports a card's blockers from the blocks relations pointing at it, with each blocker's state", async () => {
    const { board } = fakeLinear({
      ListIssues: [
        issuesPage(
          [
            // MEN-1 is blocked by MEN-2 (ready) and MEN-3 (done); MEN-2 has no blockers of its own.
            {
              identifier: "MEN-1",
              state: "Ready",
              blockedBy: [{ identifier: "MEN-2", state: "Ready" }, { identifier: "MEN-3", state: "Done" }],
            },
            { identifier: "MEN-2", state: "Ready" },
          ],
          false,
        ),
      ],
    });

    const { cards } = await board.listCards({ triggerStates: ["Ready"], claimStates: [] });

    expect(cards.find((card) => card.key === "MEN-1")?.blockedBy).toEqual([
      { key: "MEN-2", state: "Ready" },
      { key: "MEN-3", state: "Done" },
    ]);
    expect(cards.find((card) => card.key === "MEN-2")?.blockedBy).toEqual([]);
  });

  it("reports its parent spec and whether it has sub-cards, from the issue's own relations", async () => {
    const { board } = fakeLinear({
      ListIssues: [
        issuesPage(
          [
            // MEN-1 is a sub-card of MEN-4; MEN-4 is a spec with MEN-1 and MEN-2 as children.
            { identifier: "MEN-1", parent: { identifier: "MEN-4", state: "In Progress" } },
            {
              identifier: "MEN-4",
              state: "In Progress",
              children: ["MEN-1", "MEN-2"],
            },
          ],
          false,
        ),
        issuesPage([], false),
      ],
    });

    const { cards } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In Progress"] });

    expect(cards.find((card) => card.key === "MEN-1")).toMatchObject({
      parent: { id: "id-MEN-4", key: "MEN-4", state: "In Progress" },
      hasSubCards: false,
    });
    expect(cards.find((card) => card.key === "MEN-4")).toMatchObject({ parent: undefined, hasSubCards: true });
  });

  it("returns a spec's sub-cards in every state, whatever their labels, following every page", async () => {
    const { board, calls } = fakeLinear({
      ReadSubCards: [
        {
          data: {
            issue: {
              children: {
                nodes: [
                  {
                    id: "id-MEN-1",
                    identifier: "MEN-1",
                    title: "Title MEN-1",
                    description: null,
                    url: "https://linear.app/x/MEN-1",
                    state: { name: "Ready" },
                    labels: { nodes: [{ name: "agent" }] },
                    inverseRelations: { nodes: [] },
                    parent: { id: "id-MEN-4", identifier: "MEN-4", state: { name: "In Progress" }, labels: { nodes: [] } },
                    children: { nodes: [] },
                  },
                  {
                    id: "id-MEN-2",
                    identifier: "MEN-2",
                    title: "Title MEN-2",
                    description: null,
                    url: "https://linear.app/x/MEN-2",
                    state: { name: "Done" },
                    labels: { nodes: [] },
                    inverseRelations: { nodes: [] },
                    parent: { id: "id-MEN-4", identifier: "MEN-4", state: { name: "In Progress" }, labels: { nodes: [] } },
                    children: { nodes: [] },
                  },
                ],
                pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
              },
            },
          },
        },
        {
          data: { issue: { children: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } },
        },
      ],
    });

    const subCards = await board.subCards(cardId("id-MEN-4"));

    expect(subCards.map((card) => [card.key, card.state, card.delegated, card.parent?.key])).toEqual([
      ["MEN-1", "Ready", true, "MEN-4"],
      ["MEN-2", "Done", false, "MEN-4"],
    ]);
    expect(calls.map((call) => call.variables)).toEqual([
      { id: "id-MEN-4", first: 100, after: null },
      { id: "id-MEN-4", first: 100, after: "cursor-1" },
    ]);
  });

  it("queries the claim states by label and the trigger states whole, following every page", async () => {
    const { board, calls } = fakeLinear({
      ListIssues: [
        issuesPage([{ identifier: "MEN-1", state: "In Progress" }], true, "cursor-1"),
        issuesPage([{ identifier: "MEN-2", state: "In Progress" }], false),
        issuesPage(["MEN-3"], true, "cursor-2"),
        issuesPage(["MEN-4"], false),
      ],
    });

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In Progress"] });

    expect(cards.map((card) => card.key)).toEqual(["MEN-1", "MEN-2", "MEN-3", "MEN-4"]);
    expect(ignored).toEqual([]);
    expect(cards[0]).toMatchObject({ id: "id-MEN-1", description: "", state: "In Progress", delegated: true });
    expect(cards.map((card) => card.repository)).toEqual(["acme/menu", "acme/menu", "acme/menu", "acme/menu"]);
    expect(calls[0]?.authorization).toBe("lin_api_test");
    expect(calls[0]?.variables.filter).toEqual({
      team: { key: { eq: "MEN" } },
      state: { name: { in: ["In Progress"] } },
      labels: { some: { name: { eq: "agent" } } },
    });
    expect(calls[1]?.variables.after).toBe("cursor-1");
    expect(calls[2]?.variables.filter).toEqual({ team: { key: { eq: "MEN" } }, state: { name: { in: ["Ready"] } } });
    expect(calls[3]?.variables.after).toBe("cursor-2");
  });

  it("reports the trigger-state cards that are not delegated as ignored, and never the ones in claim states", async () => {
    const { board } = fakeLinear({
      ListIssues: [
        issuesPage([{ identifier: "MEN-1", state: "In Progress" }], false),
        issuesPage(["MEN-2", { identifier: "MEN-3", labels: [] }, { identifier: "MEN-4", labels: ["bug"] }], false),
      ],
    });

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In Progress"] });

    expect(cards.map((card) => card.key)).toEqual(["MEN-1", "MEN-2"]);
    expect(ignored.map((card) => [card.key, card.reason])).toEqual([
      ["MEN-3", "not delegated"],
      ["MEN-4", "not delegated"],
    ]);
    expect(ignored[0]).toMatchObject({ id: "id-MEN-3", title: "Title MEN-3", state: "Ready", repository: "acme/menu" });
  });

  it("looks up the running cards the watched states no longer hold, to report where each one went", async () => {
    const { board, calls } = fakeLinear({
      ListIssues: [
        issuesPage([{ identifier: "MEN-1", state: "In Progress" }], false),
        issuesPage([], false),
        issuesPage([{ identifier: "MEN-2", state: "Done" }, { identifier: "MEN-3", state: "In Progress", labels: [] }], false),
      ],
    });

    const { cards, departed } = await board.listCards({
      triggerStates: ["Ready"],
      claimStates: ["In Progress"],
      running: ["id-MEN-1", "id-MEN-2", "id-MEN-3"].map(cardId),
    });

    expect(cards.map((card) => card.key)).toEqual(["MEN-1"]);
    expect(departed.map((card) => [card.key, card.state, card.delegated])).toEqual([
      ["MEN-2", "Done", true],
      ["MEN-3", "In Progress", false],
    ]);
    expect(departed[0]).toMatchObject({ id: "id-MEN-2", repository: "acme/menu" });
    expect(calls[2]?.variables.filter).toEqual({ team: { key: { eq: "MEN" } }, id: { in: ["id-MEN-2", "id-MEN-3"] } });
  });

  it("sends no lookup when every running card is still in a watched state", async () => {
    const { board, calls } = fakeLinear({
      ListIssues: [issuesPage([{ identifier: "MEN-1", state: "In Progress" }], false), issuesPage([], false)],
    });

    const { departed } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In Progress"], running: ["id-MEN-1"].map(cardId) });

    expect(departed).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it("reads every watched state in one query when the board has no delegation label", async () => {
    const { board, calls } = fakeLinear(
      { ListIssues: [issuesPage([{ identifier: "MEN-1", labels: [] }, { identifier: "MEN-2", state: "In Progress", labels: [] }], false)] },
      { autopilot: "autopilot", cloud: "agent:cloud" },
    );

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In Progress"] });

    expect(cards.map((card) => [card.key, card.delegated])).toEqual([["MEN-1", true], ["MEN-2", true]]);
    expect(ignored).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.variables.filter).toEqual({ team: { key: { eq: "MEN" } }, state: { name: { in: ["Ready", "In Progress"] } } });
  });

  it("moves a card by resolving the state name to the team's state id once", async () => {
    const ok = { data: { issueUpdate: { success: true } } };
    const { board, calls } = fakeLinear({ WorkflowStates: [states], MoveIssue: [ok, ok] });

    await board.moveCard(cardId("id-MEN-1"), "In Progress");
    await board.moveCard(cardId("id-MEN-1"), "Ready");

    const moves = calls.filter((call) => call.query.includes("MoveIssue"));
    expect(moves.map((call) => call.variables)).toEqual([
      { id: "id-MEN-1", stateId: "s-progress" },
      { id: "id-MEN-1", stateId: "s-ready" },
    ]);
    expect(calls.filter((call) => call.query.includes("WorkflowStates"))).toHaveLength(1);
  });

  it("refuses to move a card to a state the team does not have", async () => {
    const { board, calls } = fakeLinear({ WorkflowStates: [states] });

    await expect(board.moveCard(cardId("id-MEN-1"), "Shipped")).rejects.toThrow('no state "Shipped"');
    expect(calls.some((call) => call.query.includes("MoveIssue"))).toBe(false);
  });

  it("signs comments with the agent role, since every write appears as the API key's owner", async () => {
    const { board, calls } = fakeLinear({ CreateComment: [{ data: { commentCreate: { success: true } } }] });

    await board.comment(cardId("id-MEN-1"), "All tests pass.", "builder");

    expect(calls[0]?.variables).toEqual({ issueId: "id-MEN-1", body: "**[agent:builder]**\n\nAll tests pass." });
  });

  it("attributes a role's work with a comment naming its driver", async () => {
    const { board, calls } = fakeLinear({ CreateComment: [{ data: { commentCreate: { success: true } } }] });

    await board.attribute(cardId("id-MEN-1"), "builder", "sonnet@claude");

    expect(calls[0]?.variables).toEqual({ issueId: "id-MEN-1", body: "**[agent:builder]**\n\n**Attribution (builder):** `sonnet@claude`" });
  });

  it("has no claim step of its own: the dispatcher's \"Run started\" comment names the driver", () => {
    const board: Board = fakeLinear({}).board;

    expect(board.claim).toBeUndefined();
  });

  it("says what a card and its parent spec need, read from the labels the board is configured with", async () => {
    const { board, calls } = fakeLinear(
      {
        ListIssues: [
          issuesPage([], false),
          issuesPage(
            [
              { identifier: "MEN-3", labels: ["agents", "remote"], parent: { identifier: "MEN-1", state: "In Progress", labels: ["agents", "chain"] } },
              { identifier: "MEN-5", labels: ["agents", "chain", "autopilot"], parent: { identifier: "MEN-2", state: "Backlog", labels: ["agent", "autopilot"] } },
              { identifier: "MEN-6", labels: ["agent", "agent:cloud"] },
            ],
            false,
          ),
        ],
      },
      { delegated: "agents", autopilot: "chain", cloud: "remote" },
    );

    const { cards, ignored } = await board.listCards({ triggerStates: ["Ready"], claimStates: ["In Progress"] });

    expect(cards.map((card) => [card.key, card.delegated, card.autopilot, card.target, card.parent])).toEqual([
      ["MEN-3", true, false, "cloud", { id: "id-MEN-1", key: "MEN-1", state: "In Progress", delegated: true, autopilot: true }],
      ["MEN-5", true, true, "local", { id: "id-MEN-2", key: "MEN-2", state: "Backlog", delegated: false, autopilot: false }],
    ]);
    expect(ignored.map((card) => [card.key, card.reason, card.delegated, card.target])).toEqual([["MEN-6", "not delegated", false, "local"]]);
    expect(calls[0]?.variables.filter).toMatchObject({ labels: { some: { name: { eq: "agents" } } } });
    expect(calls[0]?.query).toMatch(/parent \{ id identifier state \{ name \} labels \{/);
  });

  it("surfaces GraphQL errors", async () => {
    const { board } = fakeLinear({ ListIssues: [{ errors: [{ message: "Authentication required" }] }] });

    await expect(board.listCards({ triggerStates: ["Ready"], claimStates: [] })).rejects.toThrow("Authentication required");
  });
});
