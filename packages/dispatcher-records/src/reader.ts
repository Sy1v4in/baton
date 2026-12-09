import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { RUN_FILE, runDirOf, runsDir, TIMELINE_FILE } from "./layout.ts";
import { type RunRecord, runRecordSchema, type TimelineEvent, timelineEventSchema } from "./schemas.ts";

export type RecordsReaderOptions = {
  /** The records directory (`RECORDS_DIR`) the dispatcher writes. */
  dir: string;
  /** Called with the run's id when listing skips a run whose records cannot be parsed. */
  onUnreadableRun?: (id: string, error: Error) => void;
};

export type RunFilter = { repository?: string; cardKey?: string };

/** Timeline events read from a byte offset, and the offset to read the next ones from. */
export type TimelineChunk = { events: TimelineEvent[]; offset: number };

const NEWLINE = 0x0a;

/** The dashboard's side of the records: read-only, and the only code besides the writer that knows the layout. */
export class RecordsReader {
  private readonly dir: string;
  private readonly onUnreadableRun: (id: string, error: Error) => void;

  constructor(options: RecordsReaderOptions) {
    this.dir = options.dir;
    this.onUnreadableRun = options.onUnreadableRun ?? (() => {});
  }

  /** Every recorded run matching `filter`, newest first. A run whose records cannot be parsed is skipped and reported. */
  async listRuns(filter: RunFilter = {}): Promise<RunRecord[]> {
    const root = runsDir(this.dir);
    const runs: RunRecord[] = [];
    for (const runDir of await runDirs(root)) {
      const raw = await readOrNull(join(runDir, RUN_FILE));
      if (raw === null) continue;
      let run: RunRecord;
      try {
        run = runRecordSchema.parse(JSON.parse(raw));
      } catch (error) {
        // One corrupt file must not hide every other run.
        this.onUnreadableRun(relative(root, runDir).split(sep).join("/"), error as Error);
        continue;
      }
      if (filter.repository !== undefined && run.repository !== filter.repository) continue;
      if (filter.cardKey !== undefined && run.cardKey !== filter.cardKey) continue;
      runs.push(run);
    }
    // Runs opened within the same millisecond still list in a stable order.
    return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.n - a.n || b.id.localeCompare(a.id));
  }

  /**
   * A run's metadata and its whole timeline, with the offset to follow it from, or null when no such run is
   * recorded (or `id` is malformed).
   */
  async readRun(id: string): Promise<{ run: RunRecord; timeline: TimelineEvent[]; offset: number } | null> {
    const run = await this.readRunRecord(id);
    if (run === null) return null;
    const { events, offset } = await this.readTimeline(id);
    return { run, timeline: events, offset };
  }

  /** A run's metadata alone, or null when no such run is recorded (or `id` is malformed). */
  async readRunRecord(id: string): Promise<RunRecord | null> {
    const runDir = runDirOf(this.dir, id);
    if (runDir === null) return null;
    const raw = await readOrNull(join(runDir, RUN_FILE));
    return raw === null ? null : runRecordSchema.parse(JSON.parse(raw));
  }

  /**
   * The timeline events written after `offset` (a byte offset into the timeline, 0 for the start). Only
   * complete lines are returned, so following a live run means calling again with the returned offset.
   */
  async readTimeline(id: string, offset = 0): Promise<TimelineChunk> {
    const runDir = runDirOf(this.dir, id);
    const content = runDir === null ? null : await readBufferOrNull(join(runDir, TIMELINE_FILE));
    if (content === null) return { events: [], offset };
    const end = content.lastIndexOf(NEWLINE) + 1;
    if (end <= offset) return { events: [], offset };
    const lines = content.subarray(offset, end).toString("utf8").split("\n").filter((line) => line !== "");
    return { events: lines.map((line) => timelineEventSchema.parse(JSON.parse(line))), offset: end };
  }
}

/** `runs/<owner>/<repo>/<card-key>/<n>`: the directories four levels down. Missing levels mean no runs yet. */
async function runDirs(root: string, depth = 4): Promise<string[]> {
  if (depth === 0) return [root];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const nested = await Promise.all(
    entries.filter((entry) => entry.isDirectory()).map((entry) => runDirs(join(root, entry.name), depth - 1)),
  );
  return nested.flat();
}

async function readOrNull(file: string): Promise<string | null> {
  return (await readBufferOrNull(file))?.toString("utf8") ?? null;
}

async function readBufferOrNull(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
