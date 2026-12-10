import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultRecordsDir, type NewRun, RecordsReader, RecordsWriter, type RunHandle } from "../src/index.ts";
import type { BoardId, CardKey, Repository } from "../src/schemas.ts";
import { corruptRunRecord, readRunFile } from "../src/testing.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kanban-records-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function newRun(overrides: Partial<NewRun> = {}): NewRun {
  return {
    repository: "acme/menu" as Repository,
    cardKey: "MEN-1" as CardKey,
    cardTitle: "Add the endpoint",
    boardId: "linear:MEN" as BoardId,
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
    await writer.openRun(newRun({ cardKey: "MEN-2" as CardKey }));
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
    await writer.openRun(newRun({ cardKey: "MEN-2" as CardKey }));
    await corruptRunRecord(dir, corrupt.id);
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

  it("redacts a secret however short it is, and an empty value redacts nothing", async () => {
    const run = await new RecordsWriter({ dir, secrets: ["k3y", ""] }).openRun(newRun());

    await run.append({ source: "agent", kind: "text", text: "the key is k3y" });

    expect((await new RecordsReader({ dir }).readRun(run.id))?.timeline.map((event) => event.text)).toEqual(["the key is [redacted]"]);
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
      // Malformed input is the validation boundary being tested: typed past the brand on purpose.
      await expect(new RecordsWriter({ dir }).openRun(newRun(overrides as Partial<NewRun>))).rejects.toThrow();
      expect(await new RecordsReader({ dir }).listRuns()).toEqual([]);
    },
  );

  it("defaults to the user's data directory, outside any repository", () => {
    expect(defaultRecordsDir({ HOME: "/home/me", XDG_DATA_HOME: "/data" })).toBe("/data/baton");
    expect(defaultRecordsDir({ HOME: "/home/me" })).toMatch(/\.local\/share\/baton$/);
  });
});

/** Writes a session file the way a harness's session store does: `<session dir>/<encoded cwd>/<session>.jsonl`. */
async function captureSession(run: RunHandle, path: string, content: string): Promise<void> {
  const file = join(run.transcriptDir, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

describe("a run's transcript", () => {
  const secret = "sk-ant-0123456789";

  it("is read back once the run is over, with every secret value redacted", async () => {
    const run = await new RecordsWriter({ dir, secrets: [secret] }).openRun(newRun());
    run.addSecrets(["iap-bearer-abcdefgh"]);
    await captureSession(run, "-repo/0b1c.jsonl", `{"text":"key ${secret}"}\n{"text":"iap-bearer-abcdefgh"}\n`);

    await run.close({ outcome: "done" });

    expect(await new RecordsReader({ dir }).readTranscript(run.id)).toEqual({
      run: expect.objectContaining({ id: run.id, outcome: "done" }),
      transcript: '{"text":"key [redacted]"}\n{"text":"[redacted]"}\n',
    });
  });

  it("is withheld while the run is open, since it is not redacted yet", async () => {
    const run = await new RecordsWriter({ dir, secrets: [secret] }).openRun(newRun());
    await captureSession(run, "-repo/0b1c.jsonl", `{"text":"${secret}"}\n`);

    expect(await new RecordsReader({ dir }).readTranscript(run.id)).toEqual({ run: expect.objectContaining({ id: run.id }), transcript: null });
  });

  it("is absent from a run whose harness produced none, and from a run that is not recorded", async () => {
    const run = await new RecordsWriter({ dir }).openRun(newRun());
    await run.close({ outcome: "failed" });
    const reader = new RecordsReader({ dir });

    expect(await reader.readTranscript(run.id)).toEqual({ run: expect.objectContaining({ outcome: "failed" }), transcript: null });
    expect(await reader.readTranscript("acme/menu/MEN-1/2")).toBeNull();
    expect(await reader.readTranscript("../escape/MEN-1/1")).toBeNull();
  });

  it("leaves Claude Code's subagent sessions out, redacted all the same", async () => {
    const run = await new RecordsWriter({ dir, secrets: [secret] }).openRun(newRun());
    await captureSession(run, "-repo/0b1c.jsonl", '{"text":"main"}\n');
    const subagent = "-repo/0b1c/subagents/agent-1.jsonl";
    await captureSession(run, subagent, `{"text":"${secret}"}\n`);

    await run.close({ outcome: "done" });

    expect((await new RecordsReader({ dir }).readTranscript(run.id))?.transcript).toBe('{"text":"main"}\n');
    expect(await readRunFile(dir, run.id, `transcript/${subagent}`)).toBe('{"text":"[redacted]"}\n');
  });

  it("is redacted with the writer's secrets and withheld when the startup sweep closes its run as interrupted", async () => {
    const run = await new RecordsWriter({ dir, secrets: [secret] }).openRun(newRun());
    run.addSecrets(["iap-bearer-abcdefgh"]);
    await captureSession(run, "-repo/0b1c.jsonl", `{"text":"${secret} iap-bearer-abcdefgh"}\n`);
    await writeFile(run.sandcastleLog, `env ${secret}\n`);

    // The next dispatcher process: the run's own handle, and the secrets it added, are gone.
    await new RecordsWriter({ dir, secrets: [secret] }).closeOpenRuns("linear:MEN" as BoardId);

    expect(await new RecordsReader({ dir }).readTranscript(run.id)).toEqual({
      run: expect.objectContaining({ outcome: "interrupted", redactedWithRunSecrets: false }),
      transcript: null,
    });
    expect(await readRunFile(dir, run.id, "transcript/-repo/0b1c.jsonl")).toBe('{"text":"[redacted] iap-bearer-abcdefgh"}\n');
    expect(await readRunFile(dir, run.id, "sandcastle.log")).toBe("env [redacted]\n");
  });

  it("is removed rather than kept in clear when it cannot be redacted", async () => {
    const run = await new RecordsWriter({ dir, secrets: [secret] }).openRun(newRun());
    await captureSession(run, "-repo/0b1c.jsonl", `{"text":"${secret}"}\n`);
    // Unreadable to the writer: it cannot redact the file, and must not leave it behind.
    await chmod(join(run.transcriptDir, "-repo/0b1c.jsonl"), 0o000);

    await run.close({ outcome: "done" });

    expect(await new RecordsReader({ dir }).readTranscript(run.id)).toEqual({ run: expect.objectContaining({ outcome: "done" }), transcript: null });
  });
});

describe("a run's Sandcastle log", () => {
  it("is redacted when the run closes", async () => {
    const run = await new RecordsWriter({ dir, secrets: ["sk-ant-0123456789"] }).openRun(newRun());
    run.addSecrets(["/tmp/kanban-agent-abc"]);
    // Sandcastle writes it itself, in clear, while the run goes on.
    await writeFile(run.sandcastleLog, "env sk-ant-0123456789 in /tmp/kanban-agent-abc\n");

    await run.close({ outcome: "done" });

    expect(await readRunFile(dir, run.id, "sandcastle.log")).toBe("env [redacted] in [redacted]\n");
  });
});
