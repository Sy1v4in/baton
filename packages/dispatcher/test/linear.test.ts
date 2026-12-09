import { describe, expect, it } from "vitest";
import type { Board } from "../src/board.ts";
import { LinearBoard } from "../src/boards/linear.ts";

type Call = { query: string; variables: Record<string, unknown>; authorization: string | null };

/** Fakes the Linear GraphQL endpoint: answers each operation by name and records what was sent. */
function fakeLinear(answers: Record<string, unknown[]>) {
  const calls: Call[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ query, variables, authorization: new Headers(init?.headers).get("Authorization") });
    const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "";
    const answer = answers[operation]?.shift();
    if (answer === undefined) throw new Error(`Unexpected operation ${operation}`);
    return new Response(JSON.stringify(answer), { status: 200 });
  };
  return { calls, board: new LinearBoard({ apiKey: "lin_api_test", teamKey: "MEN", repository: "acme/menu", fetch }) };
}

const states = { data: { workflowStates: { nodes: [{ id: "s-ready", name: "Ready" }, { id: "s-progress", name: "In Progress" }] } } };

function issuesPage(identifiers: string[], hasNextPage: boolean, endCursor: string | null = null) {
  return {
    data: {
      issues: {
        nodes: identifiers.map((identifier) => ({
          id: `id-${identifier}`,
          identifier,
          title: `Title ${identifier}`,
          description: null,
          url: `https://linear.app/x/${identifier}`,
          state: { name: "Ready" },
          labels: { nodes: [{ name: "agent" }] },
        })),
        pageInfo: { hasNextPage, endCursor },
      },
    },
  };
}

describe("LinearBoard", () => {
  it("queries one team's cards by state and label, following every page", async () => {
    const { board, calls } = fakeLinear({
      ListIssues: [issuesPage(["MEN-1"], true, "cursor-1"), issuesPage(["MEN-2"], false)],
    });

    const cards = await board.listCards({ states: ["Ready", "In Progress"], label: "agent" });

    expect(cards.map((card) => card.key)).toEqual(["MEN-1", "MEN-2"]);
    expect(cards[0]).toMatchObject({ id: "id-MEN-1", description: "", state: "Ready", labels: ["agent"] });
    expect(cards.map((card) => card.repository)).toEqual(["acme/menu", "acme/menu"]);
    expect(calls[0]?.authorization).toBe("lin_api_test");
    expect(calls[0]?.variables.filter).toEqual({
      team: { key: { eq: "MEN" } },
      state: { name: { in: ["Ready", "In Progress"] } },
      labels: { some: { name: { eq: "agent" } } },
    });
    expect(calls[1]?.variables.after).toBe("cursor-1");
  });

  it("moves a card by resolving the state name to the team's state id once", async () => {
    const ok = { data: { issueUpdate: { success: true } } };
    const { board, calls } = fakeLinear({ WorkflowStates: [states], MoveIssue: [ok, ok] });

    await board.moveCard("id-MEN-1", "In Progress");
    await board.moveCard("id-MEN-1", "Ready");

    const moves = calls.filter((call) => call.query.includes("MoveIssue"));
    expect(moves.map((call) => call.variables)).toEqual([
      { id: "id-MEN-1", stateId: "s-progress" },
      { id: "id-MEN-1", stateId: "s-ready" },
    ]);
    expect(calls.filter((call) => call.query.includes("WorkflowStates"))).toHaveLength(1);
  });

  it("refuses to move a card to a state the team does not have", async () => {
    const { board, calls } = fakeLinear({ WorkflowStates: [states] });

    await expect(board.moveCard("id-MEN-1", "Shipped")).rejects.toThrow('no state "Shipped"');
    expect(calls.some((call) => call.query.includes("MoveIssue"))).toBe(false);
  });

  it("signs comments with the agent role, since every write appears as the API key's owner", async () => {
    const { board, calls } = fakeLinear({ CreateComment: [{ data: { commentCreate: { success: true } } }] });

    await board.comment("id-MEN-1", "All tests pass.", "builder");

    expect(calls[0]?.variables).toEqual({ issueId: "id-MEN-1", body: "**[agent:builder]**\n\nAll tests pass." });
  });

  it("has no claim step of its own: the dispatcher's \"Run started\" comment names the driver", () => {
    const board: Board = fakeLinear({}).board;

    expect(board.claim).toBeUndefined();
  });

  it("surfaces GraphQL errors", async () => {
    const { board } = fakeLinear({ ListIssues: [{ errors: [{ message: "Authentication required" }] }] });

    await expect(board.listCards({ states: ["Ready"] })).rejects.toThrow("Authentication required");
  });
});
