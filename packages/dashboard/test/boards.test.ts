import type { BoardId, CardKey, IgnoredReason, Repository, RunId } from "@baton/dispatcher-records";
import { describe, expect, it } from "vitest";
import { dashboard, dispatcherAt, newStatus } from "./helpers.ts";
import { type SseMessage, subscribe } from "./sse.ts";

const TICK = Date.parse("2026-12-09T10:00:00.000Z");
const POLL_INTERVAL_MS = 30_000;

describe("GET /api/boards", () => {
  it("lists no boards before any dispatcher has ticked", async () => {
    const server = await dashboard();

    const response = await server.get("/api/boards");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ boards: [] });
  });

  it("returns each board's dispatcher status with its running and waiting cards", async () => {
    const server = await dashboard({ now: () => TICK + 1_000 });
    await dispatcherAt(server, () => TICK).writeStatus(
      newStatus({
        slots: { used: 1, max: 1 },
        baseFetch: "failed",
        lastPollFailure: { message: "fetch failed", count: 3, at: "2026-12-09T09:59:30.000Z" },
        verdicts: [
          { repository: "acme/menu" as Repository, cardKey: "MEN-1" as CardKey, title: "Add the endpoint", verdict: "running", runId: "acme/menu/MEN-1/1" as RunId },
          { repository: "acme/menu" as Repository, cardKey: "MEN-2" as CardKey, title: "Fix the menu", verdict: "waiting", reason: "no free slot" },
        ],
      }),
    );

    const body = await (await server.get("/api/boards")).json();

    expect(body.boards).toEqual([
      {
        boardId: "linear:MEN",
        repositories: ["acme/menu"],
        host: "devbox",
        pid: 4242,
        lastTickAt: "2026-12-09T10:00:00.000Z",
        pollIntervalMs: POLL_INTERVAL_MS,
        slots: { used: 1, max: 1 },
        baseFetch: "failed",
        lastPollFailure: { message: "fetch failed", count: 3, at: "2026-12-09T09:59:30.000Z" },
        liveness: "alive",
        running: [{ repository: "acme/menu", cardKey: "MEN-1", title: "Add the endpoint", verdict: "running", runId: "acme/menu/MEN-1/1" }],
        waiting: [{ repository: "acme/menu", cardKey: "MEN-2", title: "Fix the menu", verdict: "waiting", reason: "no free slot" }],
        ignored: [],
      },
    ]);
  });

  it("groups the ignored cards by reason, with their count, reasons in alphabetical order", async () => {
    const server = await dashboard({ now: () => TICK + 1_000 });
    const ignored = (cardKey: string, reason: IgnoredReason) =>
      ({ repository: "acme/menu" as Repository, cardKey: cardKey as CardKey, title: `Card ${cardKey}`, verdict: "ignored", reason }) as const;
    await dispatcherAt(server, () => TICK).writeStatus(
      newStatus({
        verdicts: [
          { repository: "acme/menu" as Repository, cardKey: "MEN-1" as CardKey, title: "Card MEN-1", verdict: "waiting", reason: "no free slot" },
          ignored("MEN-2", "not delegated"),
          ignored("MEN-3", "Driver present"),
          ignored("MEN-4", "not delegated"),
          ignored("MEN-5", "sandbox target not supported by the rule's harness"),
          ignored("MEN-6", "not delegated"),
          ignored("MEN-7", "open blocker"),
          ignored("MEN-8", "nested spec"),
          ignored("MEN-9", "spec without autopilot"),
          ignored("MEN-10", "publishing disabled"),
        ],
      }),
    );

    const [board] = (await (await server.get("/api/boards")).json()).boards;

    expect(board.ignored).toEqual([
      { reason: "Driver present", count: 1, cards: [ignored("MEN-3", "Driver present")] },
      { reason: "nested spec", count: 1, cards: [ignored("MEN-8", "nested spec")] },
      { reason: "not delegated", count: 3, cards: [ignored("MEN-2", "not delegated"), ignored("MEN-4", "not delegated"), ignored("MEN-6", "not delegated")] },
      { reason: "open blocker", count: 1, cards: [ignored("MEN-7", "open blocker")] },
      { reason: "publishing disabled", count: 1, cards: [ignored("MEN-10", "publishing disabled")] },
      {
        reason: "sandbox target not supported by the rule's harness",
        count: 1,
        cards: [ignored("MEN-5", "sandbox target not supported by the rule's harness")],
      },
      { reason: "spec without autopilot", count: 1, cards: [ignored("MEN-9", "spec without autopilot")] },
    ]);
    expect(board.waiting.map((card: { cardKey: string }) => card.cardKey)).toEqual(["MEN-1"]);
  });

  it("reports a board as stale once two poll intervals pass without a tick", async () => {
    let now = TICK + 2 * POLL_INTERVAL_MS;
    const server = await dashboard({ now: () => now });
    await dispatcherAt(server, () => TICK).writeStatus(newStatus({ pollIntervalMs: POLL_INTERVAL_MS }));
    await dispatcherAt(server, () => TICK).writeStatus(newStatus({ boardId: "github:acme/projects/3" as BoardId, pollIntervalMs: 60_000 }));

    const liveness = async () =>
      ((await (await server.get("/api/boards")).json()).boards as { boardId: string; liveness: string }[]).map(
        (board) => `${board.boardId} ${board.liveness}`,
      );

    expect(await liveness()).toEqual(["github:acme/projects/3 alive", "linear:MEN alive"]);
    now += 1;
    expect(await liveness()).toEqual(["github:acme/projects/3 alive", "linear:MEN stale"]);
  });
});

describe("GET /api/boards/events", () => {
  type Boards = { boards: { boardId: string; liveness: string; slots: { used: number } }[] };
  const boardsOf = (message: SseMessage): Boards => JSON.parse(message.data) as Boards;

  it("streams the boards at once, then each new dispatcher status", async () => {
    let tick = TICK;
    const server = await dashboard({ now: () => tick });
    const dispatcher = dispatcherAt(server, () => tick);
    await dispatcher.writeStatus(newStatus());
    const stream = await subscribe(`${server.url}/api/boards/events`);

    expect(stream.status).toBe(200);
    expect(boardsOf(await stream.next()).boards).toEqual([expect.objectContaining({ boardId: "linear:MEN", slots: { used: 0, max: 2 } })]);

    tick += POLL_INTERVAL_MS;
    await dispatcher.writeStatus(newStatus({ slots: { used: 1, max: 2 } }));

    expect(boardsOf(await stream.next()).boards).toEqual([expect.objectContaining({ slots: { used: 1, max: 2 } })]);
    stream.close();
  });

  it("streams a board turning stale, though its dispatcher writes nothing", async () => {
    let now = TICK;
    const server = await dashboard({ now: () => now });
    await dispatcherAt(server, () => TICK).writeStatus(newStatus({ pollIntervalMs: POLL_INTERVAL_MS }));
    const stream = await subscribe(`${server.url}/api/boards/events`);
    expect(boardsOf(await stream.next()).boards.map((board) => board.liveness)).toEqual(["alive"]);

    now += 2 * POLL_INTERVAL_MS + 1;

    expect(boardsOf(await stream.next()).boards.map((board) => board.liveness)).toEqual(["stale"]);
    stream.close();
  });
});
