import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultRecordsDir, type NewRun, RecordsReader, RecordsWriter } from "../src/index.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kanban-records-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function newRun(overrides: Partial<NewRun> = {}): NewRun {
  return {
    repository: "acme/menu",
    cardKey: "MEN-1",
    cardTitle: "Add the endpoint",
    boardId: "linear:MEN",
    role: "builder",
    harness: "claude",
    model: "sonnet",
    target: "local",
    branch: "agent/men-1",
    ...overrides,
  };
}

describe("dispatcher records", () => {
  it("lists runs newest first, by card when asked", async () => {
    const writer = new RecordsWriter({ dir });
    await writer.openRun(newRun());
    await writer.openRun(newRun({ cardKey: "MEN-2" }));
    await writer.openRun(newRun());
    const reader = new RecordsReader({ dir });

    expect((await reader.listRuns()).map((run) => run.id)).toEqual(["acme/menu/MEN-1/2", "acme/menu/MEN-2/1", "acme/menu/MEN-1/1"]);
    expect((await reader.listRuns({ repository: "acme/menu", cardKey: "MEN-1" })).map((run) => run.id)).toEqual([
      "acme/menu/MEN-1/2",
      "acme/menu/MEN-1/1",
    ]);
  });

  it("skips a run whose records are unreadable when listing, and reports it", async () => {
    const writer = new RecordsWriter({ dir });
    const corrupt = await writer.openRun(newRun());
    await writer.openRun(newRun({ cardKey: "MEN-2" }));
    // The one place a test touches the layout: nothing else can produce a corrupt run file.
    await writeFile(join(corrupt.dir, "run.json"), "{ not json");
    const unreadable: string[] = [];
    const reader = new RecordsReader({ dir, onUnreadableRun: (id) => unreadable.push(id) });

    expect((await reader.listRuns()).map((run) => run.id)).toEqual(["acme/menu/MEN-2/1"]);
    expect(unreadable).toEqual(["acme/menu/MEN-1/1"]);
  });

  it("lists no runs in a records directory the dispatcher has not written yet", async () => {
    expect(await new RecordsReader({ dir: join(dir, "missing") }).listRuns()).toEqual([]);
  });

  it("follows a timeline from an offset, returning only the events written since", async () => {
    const run = await new RecordsWriter({ dir }).openRun(newRun());
    const reader = new RecordsReader({ dir });
    await run.append({ source: "dispatcher", kind: "claim", text: "Claimed" });

    const first = await reader.readTimeline(run.id);
    await run.append({ source: "agent", kind: "tool", text: "npm test", tool: "Bash" });
    const next = await reader.readTimeline(run.id, first.offset);
    const idle = await reader.readTimeline(run.id, next.offset);

    expect(first.events.map((event) => event.text)).toEqual(["Claimed"]);
    expect(next.events).toEqual([expect.objectContaining({ source: "agent", kind: "tool", text: "npm test", tool: "Bash" })]);
    expect(idle).toEqual({ events: [], offset: next.offset });
  });

  it("closes a run once", async () => {
    const run = await new RecordsWriter({ dir }).openRun(newRun());
    await run.close({ outcome: "done", summary: "Done." });

    await expect(run.close({ outcome: "failed" })).rejects.toThrow("already closed");
    expect((await new RecordsReader({ dir }).readRun(run.id))?.run).toMatchObject({ outcome: "done", summary: "Done." });
  });

  it.each(["../escape/MEN-1/1", "acme/menu/MEN-1", "acme/menu/MEN-1/0", "acme/menu/../1", "acme/menu/MEN-1/1/extra"])(
    "finds no run for the malformed id %s",
    async (id) => {
      await new RecordsWriter({ dir }).openRun(newRun());

      expect(await new RecordsReader({ dir }).readRun(id)).toBeNull();
      expect(await new RecordsReader({ dir }).readTimeline(id)).toEqual({ events: [], offset: 0 });
    },
  );

  it.each([{ cardKey: ".." }, { cardKey: "MEN/1" }, { repository: "acme" }, { repository: "../menu" }])(
    "refuses to open a run outside the records for %o",
    async (overrides) => {
      await expect(new RecordsWriter({ dir }).openRun(newRun(overrides))).rejects.toThrow();
      expect(await new RecordsReader({ dir }).listRuns()).toEqual([]);
    },
  );

  it("defaults to the user's data directory, outside any repository", () => {
    expect(defaultRecordsDir({ HOME: "/home/me", XDG_DATA_HOME: "/data" })).toBe("/data/kanban-agents");
    expect(defaultRecordsDir({ HOME: "/home/me" })).toMatch(/\.local\/share\/kanban-agents$/);
  });
});
