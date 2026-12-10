import { corruptRunRecord } from "@baton/dispatcher-records/testing";
import type { BoardId, CardKey } from "@baton/dispatcher-records";
import { describe, expect, it } from "vitest";
import { dashboard, dispatcherAt, newRun, newStatus } from "./helpers.ts";

describe("GET /api/runs/<run id>", () => {
  it("returns a closed run's metadata and its timeline", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    await run.append({ source: "dispatcher", kind: "claim", text: "Claimed for builder" });
    await run.append({ source: "agent", kind: "tool", text: "npm test", tool: "Bash" });
    await run.close({ outcome: "done", commits: ["abc1234"], pullRequestUrl: "https://github.com/acme/menu/pull/7", summary: "Added it" });

    const response = await server.get("/api/runs/acme/menu/MEN-1/1");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    const body = await response.json();
    expect(body.run).toMatchObject({
      id: "acme/menu/MEN-1/1",
      repository: "acme/menu",
      cardKey: "MEN-1",
      cardTitle: "Add the endpoint",
      role: "builder",
      harness: "claude",
      model: "sonnet",
      target: "local",
      branch: "agent/men-1",
      outcome: "done",
      commits: ["abc1234"],
      pullRequestUrl: "https://github.com/acme/menu/pull/7",
      summary: "Added it",
    });
    expect(body.timeline).toEqual([
      expect.objectContaining({ source: "dispatcher", kind: "claim", text: "Claimed for builder" }),
      expect.objectContaining({ source: "agent", kind: "tool", text: "npm test", tool: "Bash" }),
    ]);
  });

  it("returns an open run with no outcome yet", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const body = await (await server.get("/api/runs/acme/menu/MEN-1/1")).json();

    expect(body.run.id).toBe("acme/menu/MEN-1/1");
    expect(body.run).not.toHaveProperty("outcome");
    expect(body.run).not.toHaveProperty("endedAt");
    expect(body.timeline).toEqual([]);
  });

  describe("presumed interrupted", () => {
    const TICK = Date.parse("2026-12-09T10:00:00.000Z");
    const POLL_INTERVAL_MS = 30_000;

    async function presumedInterrupted({ open, boardAgeMs }: { open: boolean; boardAgeMs: number | null }): Promise<unknown> {
      const server = await dashboard({ now: () => TICK + (boardAgeMs ?? 0) });
      const run = await server.writer.openRun(newRun({ boardId: "linear:MEN" as BoardId }));
      if (!open) await run.close({ outcome: "done" });
      if (boardAgeMs !== null) {
        await dispatcherAt(server, () => TICK).writeStatus(newStatus({ boardId: "linear:MEN" as BoardId, pollIntervalMs: POLL_INTERVAL_MS }));
      }
      return (await (await server.get("/api/runs/acme/menu/MEN-1/1")).json()).presumedInterrupted;
    }

    it("marks an open run whose board status is stale", async () => {
      expect(await presumedInterrupted({ open: true, boardAgeMs: 2 * POLL_INTERVAL_MS + 1 })).toBe(true);
    });

    it("marks an open run whose board has no dispatcher status at all", async () => {
      expect(await presumedInterrupted({ open: true, boardAgeMs: null })).toBe(true);
    });

    it("leaves an open run alone while its board's dispatcher ticks", async () => {
      expect(await presumedInterrupted({ open: true, boardAgeMs: 2 * POLL_INTERVAL_MS })).toBe(false);
    });

    it("leaves a closed run alone, even on a stale board", async () => {
      expect(await presumedInterrupted({ open: false, boardAgeMs: 2 * POLL_INTERVAL_MS + 1 })).toBe(false);
    });

    it("shows the run as interrupted once the restarted dispatcher has swept it", async () => {
      const server = await dashboard({ now: () => TICK + 2 * POLL_INTERVAL_MS + 1 });
      await server.writer.openRun(newRun({ boardId: "linear:MEN" as BoardId }));
      await dispatcherAt(server, () => TICK).writeStatus(newStatus({ boardId: "linear:MEN" as BoardId, pollIntervalMs: POLL_INTERVAL_MS }));
      expect((await (await server.get("/api/runs/acme/menu/MEN-1/1")).json()).presumedInterrupted).toBe(true);

      await server.writer.closeOpenRuns("linear:MEN" as BoardId);

      const body = await (await server.get("/api/runs/acme/menu/MEN-1/1")).json();
      expect(body.run.outcome).toBe("interrupted");
      expect(body.presumedInterrupted).toBe(false);
    });
  });

  it("answers 404 for a run that is not recorded", async () => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const response = await server.get("/api/runs/acme/menu/MEN-1/2");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no run acme/menu/MEN-1/2" });
  });

  it.each([
    ["a run number that is not one", "/api/runs/acme/menu/MEN-1/latest"],
    ["a path escaping the records", "/api/runs/acme/menu/%2E%2E/1"],
    ["too few segments", "/api/runs/acme/menu/MEN-1"],
  ])("answers 404 for %s", async (_, path) => {
    const server = await dashboard();
    await server.writer.openRun(newRun());

    const response = await server.get(path);

    expect(response.status).toBe(404);
    expect(await response.json()).toHaveProperty("error");
  });

  it("answers 500 naming the run whose records are corrupt, and keeps serving the others", async () => {
    const server = await dashboard();
    const corrupt = await server.writer.openRun(newRun());
    await server.writer.openRun(newRun({ cardKey: "MEN-2" as CardKey }));
    await corruptRunRecord(server.recordsDir, corrupt.id);

    const response = await server.get("/api/runs/acme/menu/MEN-1/1");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "the records of run acme/menu/MEN-1/1 are unreadable" });
    expect((await server.get("/api/runs/acme/menu/MEN-2/1")).status).toBe(200);
  });
});
