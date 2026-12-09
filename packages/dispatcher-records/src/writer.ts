import { appendFile, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cardDir, RUN_FILE, runId, SANDCASTLE_LOG_FILE, TIMELINE_FILE } from "./layout.ts";
import { Redactor } from "./redaction.ts";
import { type RunOutcome, type RunRecord, runRecordSchema, type TimelineEvent, timelineEventSchema } from "./schemas.ts";

export type RecordsWriterOptions = {
  /** The records directory (`RECORDS_DIR`). Created on first write. */
  dir: string;
  /**
   * Values never written to disk, replaced by `[redacted]` in every run: the credentials known at startup.
   * A run adds the ones it injects into its sandbox with `RunHandle.addSecrets`.
   */
  secrets?: string[];
};

/** What the dispatcher knows about a run when it claims the card. */
export type NewRun = Omit<RunRecord, "id" | "n" | "startedAt" | "endedAt" | "outcome" | "commits" | "pullRequestUrl" | "summary">;

/** A timeline event as its author sees it; the handle stamps the time. */
export type NewEvent = Omit<TimelineEvent, "at">;

/** How a run ended. Fields left out keep the values recorded at open (the branch planned at claim). */
export type RunClosing = {
  outcome: Exclude<RunOutcome, "interrupted">;
  branch?: string;
  commits?: string[];
  pullRequestUrl?: string;
  summary?: string;
};

/**
 * The dispatcher's side of the records. A board has a single writer (ADR 0007), which is what makes
 * counting a card's runs a safe way to number the next one.
 */
export class RecordsWriter {
  private readonly dir: string;
  private readonly secrets: string[];

  constructor(options: RecordsWriterOptions) {
    this.dir = options.dir;
    this.secrets = options.secrets ?? [];
  }

  /** Opens the card's next run: `<n>` is one more than the highest run already recorded for the card. */
  async openRun(run: NewRun): Promise<RunHandle> {
    const parent = cardDir(this.dir, run.repository, run.cardKey);
    await mkdir(parent, { recursive: true });
    const n = (await recordedRunNumbers(parent)).reduce((highest, value) => Math.max(highest, value), 0) + 1;
    const runDir = join(parent, String(n));
    // Not recursive: an existing directory fails instead of being written over.
    await mkdir(runDir);
    const record: RunRecord = runRecordSchema.parse({
      ...run,
      id: runId(run.repository, run.cardKey, n),
      n,
      startedAt: new Date().toISOString(),
      commits: [],
    });
    return RunHandle.create(runDir, record, new Redactor(this.secrets));
  }
}

/**
 * One open run: the dispatcher and its agent append to its timeline, and the dispatcher closes it with its
 * outcome. Writes happen one at a time in call order, so events appended without waiting (the agent's stream)
 * still land in order, before anything appended after them and before the closure.
 */
export class RunHandle {
  /** The run's own directory, where its other files (transcript, Sandcastle log) belong. */
  readonly dir: string;
  private record: RunRecord;
  private readonly redactor: Redactor;
  /** The last write in the queue; never rejects, so one failed write does not fail the next ones. */
  private written: Promise<void> = Promise.resolve();

  private constructor(dir: string, record: RunRecord, redactor: Redactor) {
    this.dir = dir;
    this.record = record;
    this.redactor = redactor;
  }

  static async create(dir: string, record: RunRecord, redactor = new Redactor([])): Promise<RunHandle> {
    const handle = new RunHandle(dir, record, redactor);
    await handle.writeRecord();
    return handle;
  }

  get id(): string {
    return this.record.id;
  }

  /** Where Sandcastle writes its log for this run (its file logging mode). */
  get sandcastleLog(): string {
    return join(this.dir, SANDCASTLE_LOG_FILE);
  }

  /**
   * Adds values to redact from this run's events from now on: the credential and the env the run injects
   * into its sandbox, known only once the run is prepared.
   */
  addSecrets(values: Iterable<string>): void {
    this.redactor.add(values);
  }

  /** Appends one event to the timeline, stamped with the current time, with every secret value redacted. */
  async append(event: NewEvent): Promise<void> {
    const line = timelineEventSchema.parse({
      at: new Date().toISOString(),
      ...event,
      text: this.redactor.redact(event.text),
      ...(event.tool === undefined ? {} : { tool: this.redactor.redact(event.tool) }),
    });
    await this.enqueue(() => appendFile(join(this.dir, TIMELINE_FILE), `${JSON.stringify(line)}\n`));
  }

  /** Records the run outcome, after every event appended before. A run closes once. */
  async close(closing: RunClosing): Promise<void> {
    if (this.record.outcome !== undefined) throw new Error(`run ${this.id} is already closed`);
    const given = Object.fromEntries(Object.entries(closing).filter(([, value]) => value !== undefined));
    this.record = runRecordSchema.parse({ ...this.record, ...given, endedAt: new Date().toISOString() });
    await this.enqueue(() => this.writeRecord());
  }

  private enqueue(write: () => Promise<void>): Promise<void> {
    const done = this.written.then(write);
    this.written = done.catch(() => {});
    return done;
  }

  /** Written to a temporary file then renamed, so a reader never sees half a record. */
  private async writeRecord(): Promise<void> {
    const file = join(this.dir, RUN_FILE);
    const tmp = `${file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(this.record, null, 2)}\n`);
    await rename(tmp, file);
  }
}

async function recordedRunNumbers(parent: string): Promise<number[]> {
  const entries = await readdir(parent, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name)).map((entry) => Number(entry.name));
}
