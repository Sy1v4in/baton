import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { entriesOf, isMissing, readOrNull } from "./files.ts";
import { cardDir, RUN_FILE, runDir, SANDCASTLE_LOG_FILE, statusDir, statusFile, TIMELINE_FILE, TRANSCRIPT_DIR } from "./layout.ts";
import { isStale } from "./liveness.ts";
import { RecordsReader } from "./reader.ts";
import { Redactor } from "./redaction.ts";
import {
  type BoardId,
  type CardKey,
  type DispatcherStatus,
  dispatcherStatusSchema,
  isRunNumber,
  type Repository,
  type RunId,
  type RunOutcome,
  type RunRecord,
  runIdOf,
  runRecordSchema,
  type TimelineEvent,
  timelineEventSchema,
} from "./schemas.ts";

export type RecordsWriterOptions = {
  /** The records directory (`RECORDS_DIR`). Created on first write. */
  dir: string;
  /**
   * Values never written to disk, replaced by `[redacted]` in every run: the credentials known at startup.
   * A run adds the ones it injects into its sandbox with `RunHandle.addSecrets`.
   */
  secrets?: string[];
  /** The machine named in every dispatcher status; this one by default. */
  host?: string;
  /** The process named in every dispatcher status; this one by default. */
  pid?: number;
  /** The clock stamping every record (runs, events, statuses) and judging a status's freshness; the system clock by default. */
  now?: () => Date;
};

/** The timeline event and the summary of a run closed by the startup sweep. */
const INTERRUPTED = "Interrupted: the dispatcher stopped while the run was open";

/** A dispatcher status as the dispatcher sees it; the writer stamps its process and the tick time. */
export type NewStatus = Omit<DispatcherStatus, "host" | "pid" | "lastTickAt">;

/** What the dispatcher knows about a run when it claims the card. */
export type NewRun = Omit<RunRecord, "id" | "n" | "startedAt" | "endedAt" | "outcome" | "commits" | "pullRequestUrl" | "summary" | "redactedWithRunSecrets">;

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
  private readonly host: string;
  private readonly pid: number;
  private readonly now: () => Date;

  constructor(options: RecordsWriterOptions) {
    this.dir = options.dir;
    this.secrets = options.secrets ?? [];
    this.host = options.host ?? hostname();
    this.pid = options.pid ?? process.pid;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Becomes the board's dispatcher (ADR 0007): refuses the board while its status is fresh and was written by another
   * live process on this host, else writes `status` as the board's first status from this process. A status written
   * on another host is taken over: whether its process lives cannot be told from here.
   */
  async takeBoard(status: NewStatus): Promise<void> {
    const current = await this.readStatus(status.boardId);
    if (
      current !== null &&
      current.host === this.host &&
      current.pid !== this.pid &&
      !isStale(current, this.now().getTime()) &&
      isAlive(current.pid)
    ) {
      throw new Error(
        `board ${status.boardId} is already watched by process ${current.pid} on ${current.host} ` +
          `(last tick at ${current.lastTickAt}): stop it, or wait until its status is stale`,
      );
    }
    await this.writeStatus(status);
  }

  /** Replaces the board's dispatcher status, stamped with this process and the current time. */
  async writeStatus(status: NewStatus): Promise<void> {
    const record = dispatcherStatusSchema.parse({ ...status, host: this.host, pid: this.pid, lastTickAt: this.now().toISOString() });
    await mkdir(statusDir(this.dir), { recursive: true });
    await writeAtomically(statusFile(this.dir, record.boardId), record);
  }

  /** The board's status, or null when there is none or it cannot be parsed: an unreadable status guards nothing. */
  private async readStatus(boardId: BoardId): Promise<DispatcherStatus | null> {
    const raw = await readOrNull(statusFile(this.dir, boardId));
    if (raw === null) return null;
    try {
      return dispatcherStatusSchema.parse(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  /**
   * Closes as `interrupted` every run of the board still open, each after a timeline event saying so, and returns
   * them closed. Called once at startup, after the board is taken: no agent outlives its dispatcher, so an open run
   * of the board can only have been left by a process that died. Runs of other boards are left to their dispatcher.
   */
  async closeOpenRuns(boardId: BoardId): Promise<RunRecord[]> {
    const open = (await new RecordsReader({ dir: this.dir }).listRuns()).filter(
      (run) => run.boardId === boardId && run.outcome === undefined,
    );
    const closed: RunRecord[] = [];
    for (const run of open) {
      const dir = runDir(this.dir, run);
      const at = this.now().toISOString();
      const event = timelineEventSchema.parse({ at, source: "dispatcher", kind: "outcome", text: INTERRUPTED });
      await appendFile(join(dir, TIMELINE_FILE), `${JSON.stringify(event)}\n`);
      // As at any closure, before the outcome: only the startup secrets are known, the run's own died with it.
      await redactRunFiles(dir, new Redactor(this.secrets));
      const record = runRecordSchema.parse({ ...run, outcome: "interrupted", endedAt: at, summary: INTERRUPTED, redactedWithRunSecrets: false });
      await writeAtomically(join(dir, RUN_FILE), record);
      closed.push(record);
    }
    return closed;
  }

  /** The card's most recent run, or null when none is recorded: a spec's stale claim is judged by its outcome. */
  async latestRun(repository: Repository, cardKey: CardKey): Promise<RunRecord | null> {
    const [latest] = await new RecordsReader({ dir: this.dir }).listRuns({ repository, cardKey });
    return latest ?? null;
  }

  /** The id of the card's most recent run, or null when none is recorded: what a stale-claim comment links to. */
  async latestRunId(repository: Repository, cardKey: CardKey): Promise<RunId | null> {
    return (await this.latestRun(repository, cardKey))?.id ?? null;
  }

  /** Opens the card's next run: `<n>` is one more than the highest run already recorded for the card. */
  async openRun(run: NewRun): Promise<RunHandle> {
    const parent = cardDir(this.dir, run.repository, run.cardKey);
    await mkdir(parent, { recursive: true });
    const n = (await recordedRunNumbers(parent)).reduce((highest, value) => Math.max(highest, value), 0) + 1;
    const dir = join(parent, String(n));
    // Not recursive: an existing directory fails instead of being written over.
    await mkdir(dir);
    const record: RunRecord = runRecordSchema.parse({
      ...run,
      id: runIdOf(run.repository, run.cardKey, n),
      n,
      startedAt: this.now().toISOString(),
      commits: [],
    });
    return RunHandle.create(dir, record, new Redactor(this.secrets), this.now);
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
  private readonly now: () => Date;
  /** The last write in the queue; never rejects, so one failed write does not fail the next ones. */
  private written: Promise<void> = Promise.resolve();

  private constructor(dir: string, record: RunRecord, redactor: Redactor, now: () => Date) {
    this.dir = dir;
    this.record = record;
    this.redactor = redactor;
    this.now = now;
  }

  /** Writes the open run's record; the writer's `openRun` is the way to open one. */
  static async create(dir: string, record: RunRecord, redactor: Redactor, now: () => Date): Promise<RunHandle> {
    const handle = new RunHandle(dir, record, redactor, now);
    await handle.writeRecord();
    return handle;
  }

  get id(): RunId {
    return this.record.id;
  }

  /** Where Sandcastle writes its log for this run (its file logging mode). */
  get sandcastleLog(): string {
    return join(this.dir, SANDCASTLE_LOG_FILE);
  }

  /**
   * Where the harness's session store writes this run's transcript. Redacted when the run closes, and only
   * read once it is closed.
   */
  get transcriptDir(): string {
    return join(this.dir, TRANSCRIPT_DIR);
  }

  /**
   * Adds values to redact from this run's events from now on: the credentials the run injects into its sandbox,
   * known only once the run is prepared (the per-run IAP bearer).
   */
  addSecrets(values: Iterable<string>): void {
    this.redactor.add(values);
  }

  /** Appends one event to the timeline, stamped with the current time, with every secret value redacted. */
  async append(event: NewEvent): Promise<void> {
    const line = timelineEventSchema.parse({
      at: this.now().toISOString(),
      ...event,
      text: this.redactor.redact(event.text),
      ...(event.tool === undefined ? {} : { tool: this.redactor.redact(event.tool) }),
    });
    await this.enqueue(() => appendFile(join(this.dir, TIMELINE_FILE), `${JSON.stringify(line)}\n`));
  }

  /**
   * Records the run outcome, after every event appended before. A run closes once. The files the harness and
   * Sandcastle wrote in the run's directory (transcript, Sandcastle log) are redacted first: a reader takes
   * the outcome as the sign they are safe to read.
   */
  async close(closing: RunClosing): Promise<void> {
    if (this.record.outcome !== undefined) throw new Error(`run ${this.id} is already closed`);
    const given = Object.fromEntries(Object.entries(closing).filter(([, value]) => value !== undefined));
    this.record = runRecordSchema.parse({ ...this.record, ...given, endedAt: this.now().toISOString(), redactedWithRunSecrets: true });
    await this.enqueue(async () => {
      await redactRunFiles(this.dir, this.redactor);
      await this.writeRecord();
    });
  }

  private enqueue(write: () => Promise<void>): Promise<void> {
    const done = this.written.then(write);
    this.written = done.catch(() => {});
    return done;
  }

  private async writeRecord(): Promise<void> {
    await writeAtomically(join(this.dir, RUN_FILE), this.record);
  }
}

/** Signal 0 checks the process exists without touching it; EPERM means it exists under another user. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Written to a temporary file then renamed, so a reader never sees half a record. */
async function writeAtomically(file: string, record: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`);
  await rename(tmp, file);
}

/**
 * Redacts, in place, the files others wrote in a run's directory: the Sandcastle log and every file of the
 * transcript directory. A file that cannot be redacted is removed rather than left in clear.
 */
async function redactRunFiles(runDir: string, redactor: Redactor): Promise<void> {
  const files = [join(runDir, SANDCASTLE_LOG_FILE), ...(await filesUnder(join(runDir, TRANSCRIPT_DIR)))];
  for (const file of files) {
    try {
      await writeFile(file, redactor.redact(await readFile(file, "utf8")));
    } catch (error) {
      if (isMissing(error)) continue;
      await rm(file, { force: true });
    }
  }
}

/** Every regular file under `dir`, at any depth; none when `dir` does not exist. */
async function filesUnder(dir: string): Promise<string[]> {
  return (await entriesOf(dir, { recursive: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

async function recordedRunNumbers(parent: string): Promise<number[]> {
  return (await entriesOf(parent)).filter((entry) => entry.isDirectory() && isRunNumber(entry.name)).map((entry) => Number(entry.name));
}
