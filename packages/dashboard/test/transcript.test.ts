import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunHandle } from "@kanban-agents/dispatcher-records";
import { describe, expect, it } from "vitest";
import { dashboard, newRun } from "./helpers.ts";

/** Writes a session file the way a harness's session store does, into the run's transcript directory. */
async function captureSession(run: RunHandle, content: string): Promise<void> {
  await mkdir(join(run.transcriptDir, "-repo"), { recursive: true });
  await writeFile(join(run.transcriptDir, "-repo", "0b1c.jsonl"), content);
}

describe("GET /api/runs/<run id>/transcript", () => {
  it("serves a closed run's transcript", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    await captureSession(run, '{"type":"user"}\n{"type":"assistant"}\n');
    await run.close({ outcome: "done" });

    const response = await server.get("/api/runs/acme/menu/MEN-1/1/transcript");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "available", transcript: '{"type":"user"}\n{"type":"assistant"}\n' });
  });

  it("says the transcript comes once the run is over, while it is running", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    await captureSession(run, '{"type":"user"}\n');

    const response = await server.get("/api/runs/acme/menu/MEN-1/1/transcript");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "running" });
  });

  it("says a run has no transcript when its harness produced none", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    await run.close({ outcome: "failed", summary: "Agent failed: no sandbox" });

    const response = await server.get("/api/runs/acme/menu/MEN-1/1/transcript");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "none" });
  });

  it("withholds the transcript of a run closed as interrupted, which was never redacted with the run's own secrets", async () => {
    const server = await dashboard();
    const run = await server.writer.openRun(newRun());
    run.addSecrets(["iap-bearer-for-run-1"]);
    await captureSession(run, '{"env":"iap-bearer-for-run-1"}\n');
    // The dispatcher died with the run open; the next one closes it, without the secrets the run had added.
    await server.writer.closeOpenRuns("linear:MEN");

    const response = await server.get("/api/runs/acme/menu/MEN-1/1/transcript");

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error:
        "the transcript of run acme/menu/MEN-1/1 is withheld: the dispatcher stopped while the run was open, " +
        "so it was never redacted with the run's own secrets",
    });
  });

  it("answers 404 for a run that is not recorded", async () => {
    const server = await dashboard();

    const response = await server.get("/api/runs/acme/menu/MEN-1/1/transcript");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "no run acme/menu/MEN-1/1" });
  });

  it("answers 500 naming the run whose records are corrupt", async () => {
    const server = await dashboard();
    const corrupt = await server.writer.openRun(newRun());
    // The one place a test touches the layout: nothing else can produce a corrupt run file.
    await writeFile(join(corrupt.dir, "run.json"), "{ not json");

    const response = await server.get("/api/runs/acme/menu/MEN-1/1/transcript");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "the records of run acme/menu/MEN-1/1 are unreadable" });
    expect(server.logs).toEqual([expect.stringMatching(/^run acme\/menu\/MEN-1\/1: unreadable records: /)]);
  });
});
