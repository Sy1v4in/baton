import { describe, expect, it } from "vitest";
import type { RunDetail, TimelineEvent } from "../shared/runs.ts";
import { dashboard, newRun } from "./helpers.ts";
import { type SseMessage, subscribe } from "./sse.ts";

const EVENTS = "/api/runs/acme/menu/MEN-1/1/events";

/** The texts of the timeline events a list of messages carries, in order. */
function timelineTexts(messages: SseMessage[]): string[] {
  return messages
    .filter((message) => message.event === "timeline")
    .flatMap((message) => (JSON.parse(message.data) as TimelineEvent[]).map((event) => event.text));
}

describe("GET /api/runs/<run id>/events", () => {
  it("streams the events appended after the page loaded, then the run's closure, and ends", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    await run.append({ source: "dispatcher", kind: "claim", text: "Claimed" });
    const detail = (await (await server.get("/api/runs/acme/menu/MEN-1/1")).json()) as RunDetail;

    const stream = await subscribe(`${server.url}${EVENTS}?offset=${detail.offset}`);
    await run.append({ source: "agent", kind: "text", text: "Reading the card." });
    await run.append({ source: "agent", kind: "tool", tool: "Bash", text: "npm test" });
    await run.close({ outcome: "done", commits: ["abc1234"], summary: "Added it" });
    const messages = await stream.rest();

    expect(stream.status).toBe(200);
    expect(timelineTexts(messages)).toEqual(["Reading the card.", "npm test"]);
    const closure = messages.at(-1);
    expect(closure?.event).toBe("closed");
    expect(JSON.parse(closure?.data ?? "null")).toMatchObject({ id: "acme/menu/MEN-1/1", outcome: "done", commits: ["abc1234"], summary: "Added it" });
  });

  it("lets a reconnecting client resume after the last event it received, without missing or duplicating any", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    await run.append({ source: "dispatcher", kind: "claim", text: "Claimed" });
    const first = await subscribe(`${server.url}${EVENTS}`);
    const received = await first.next();
    first.close();

    await run.append({ source: "agent", kind: "text", text: "While disconnected." });
    // EventSource reconnects to the same URL, sending the last id it saw.
    const resumed = await subscribe(`${server.url}${EVENTS}`, { lastEventId: received.id });
    await run.close({ outcome: "blocked" });
    const rest = await resumed.rest();

    expect(timelineTexts([received])).toEqual(["Claimed"]);
    expect(timelineTexts(rest)).toEqual(["While disconnected."]);
    expect(rest.at(-1)?.event).toBe("closed");
  });

  it("sends a closed run's remaining events and its closure at once", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    await run.append({ source: "dispatcher", kind: "claim", text: "Claimed" });
    await run.close({ outcome: "failed", summary: "Agent failed: boom" });

    const messages = await (await subscribe(`${server.url}${EVENTS}`)).rest();

    expect(messages.map((message) => message.event)).toEqual(["timeline", "closed"]);
    expect(timelineTexts(messages)).toEqual(["Claimed"]);
    expect(JSON.parse(messages[1]?.data ?? "null")).toMatchObject({ outcome: "failed" });
  });

  it("answers 404 for a run that is not recorded", async () => {
    const server = await dashboard();

    const response = await server.get(EVENTS);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no run acme/menu/MEN-1/1" });
  });

  it("refuses an offset that is not a byte offset", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const response = await server.get(`${EVENTS}?offset=-3`);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "offset must be a non-negative integer, got \"-3\"" });
  });
});
