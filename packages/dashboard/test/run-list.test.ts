import { corruptRunRecord } from "@baton/dispatcher-records/testing";
import type { CardKey, Repository } from "@baton/dispatcher-records";
import { describe, expect, it } from "vitest";
import { dashboard, newRun } from "./helpers.ts";

/** Runs opened in the same millisecond tie on `startedAt`; a pause makes the start order the only order. */
const nextMillisecond = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("GET /api/runs", () => {
  it("lists every run newest first", async () => {
    const server = await dashboard();
    const oldest = await server.writer.openRun(newRun({ cardKey: "MEN-2" as CardKey }));
    await oldest.close({ outcome: "done", pullRequestUrl: "https://github.com/acme/menu/pull/7" });
    await nextMillisecond();
    await server.writer.openRun(newRun({ cardKey: "MEN-1" as CardKey }));
    await nextMillisecond();
    await server.writer.openRun(newRun({ repository: "acme/api" as Repository, cardKey: "API-3" as CardKey }));

    const response = await server.get("/api/runs");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.runs.map((run: { id: string }) => run.id)).toEqual(["acme/api/API-3/1", "acme/menu/MEN-1/1", "acme/menu/MEN-2/1"]);
    expect(body.runs[2]).toMatchObject({
      repository: "acme/menu",
      cardKey: "MEN-2",
      cardTitle: "Add the endpoint",
      role: "builder",
      harness: "claude",
      model: "sonnet",
      outcome: "done",
      pullRequestUrl: "https://github.com/acme/menu/pull/7",
    });
  });

  it("lists only the card's runs, newest first, when filtered by repository and card key", async () => {
    const server = await dashboard();
    const first = await server.writer.openRun(newRun({ cardKey: "MEN-1" as CardKey }));
    await first.close({ outcome: "blocked" });
    await server.writer.openRun(newRun({ cardKey: "MEN-2" as CardKey }));
    // Same card key, another repository: a different card.
    await server.writer.openRun(newRun({ repository: "acme/api" as Repository, cardKey: "MEN-1" as CardKey }));
    await nextMillisecond();
    await server.writer.openRun(newRun({ cardKey: "MEN-1" as CardKey }));

    const body = await (await server.get("/api/runs?repository=acme%2Fmenu&cardKey=MEN-1")).json();

    expect(body.runs.map((run: { id: string }) => run.id)).toEqual(["acme/menu/MEN-1/2", "acme/menu/MEN-1/1"]);
  });

  it("lists only the repository's runs when filtered by repository alone", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun({ cardKey: "MEN-1" as CardKey }));
    await server.writer.openRun(newRun({ repository: "acme/api" as Repository, cardKey: "API-1" as CardKey }));

    const body = await (await server.get("/api/runs?repository=acme/api")).json();

    expect(body.runs.map((run: { id: string }) => run.id)).toEqual(["acme/api/API-1/1"]);
  });

  it("lists no runs for a card that has none", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun({ cardKey: "MEN-1" as CardKey }));

    const response = await server.get("/api/runs?repository=acme/menu&cardKey=MEN-9");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ runs: [] });
  });

  it("leaves out a run whose records are corrupt, logs it, and lists the others", async () => {
    const server = await dashboard();
    const corrupt = await server.writer.openRun(newRun({ cardKey: "MEN-1" as CardKey }));
    await server.writer.openRun(newRun({ cardKey: "MEN-2" as CardKey }));
    await corruptRunRecord(server.recordsDir, corrupt.id);

    const response = await server.get("/api/runs");

    expect(response.status).toBe(200);
    expect((await response.json()).runs.map((run: { id: string }) => run.id)).toEqual(["acme/menu/MEN-2/1"]);
    expect(server.logs).toEqual([expect.stringMatching(/^run acme\/menu\/MEN-1\/1: unreadable records: /)]);
  });
});
