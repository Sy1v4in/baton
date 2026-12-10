import { homedir } from "node:os";
import { join } from "node:path";
import { cardKeySchema, parseRunId, repositorySchema, type BoardId, type CardKey, type Repository } from "./schemas.ts";

/**
 * Where the records live under the records directory. Only the writer, the reader and the test-only entry
 * (`testing.ts`) know it:
 *
 * ```
 * runs/<owner>/<repo>/<card-key>/<n>/run.json        metadata, rewritten on open and close
 * runs/<owner>/<repo>/<card-key>/<n>/timeline.jsonl  one event per line, append-only
 * runs/<owner>/<repo>/<card-key>/<n>/sandcastle.log   Sandcastle's own log of the run, redacted at close
 * runs/<owner>/<repo>/<card-key>/<n>/transcript/      the harness's session store for the run, redacted at close
 * status/<board-id>.json                             one board's dispatcher status, rewritten every tick
 * ```
 *
 * The transcript directory is laid out by the harness's session store (Sandcastle's), not by the records:
 * the session file sits at `<encoded cwd>/<session>.jsonl`, Claude Code's subagent sessions deeper down.
 */
export const RUN_FILE = "run.json";
export const TIMELINE_FILE = "timeline.jsonl";
export const SANDCASTLE_LOG_FILE = "sandcastle.log";
export const TRANSCRIPT_DIR = "transcript";

export function statusDir(root: string): string {
  return join(root, "status");
}

/** A board id holds `:` and `/` (`github:acme/projects/3`): encoded, it is a single file name that cannot escape. */
export function statusFile(root: string, boardId: BoardId): string {
  return join(statusDir(root), `${encodeURIComponent(boardId)}.json`);
}

/** `$XDG_DATA_HOME/baton`, else `~/.local/share/baton`: outside any repository, so a `git clean` keeps it. */
export function defaultRecordsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "baton");
}

export function runsDir(root: string): string {
  return join(root, "runs");
}

/** The directory holding every run of one card. Refuses a repository or key that would escape the records. */
export function cardDir(root: string, repository: Repository, cardKey: CardKey): string {
  const [owner, repo] = repositorySchema.parse(repository).split("/") as [string, string];
  return join(runsDir(root), owner, repo, cardKeySchema.parse(cardKey));
}

/** The run's directory, or null when `id` is not a well-formed `<owner>/<repo>/<card-key>/<n>`. */
export function runDirOf(root: string, id: string): string | null {
  const run = parseRunId(id);
  return run === null ? null : runDir(root, run);
}

export function runDir(root: string, run: { repository: Repository; cardKey: CardKey; n: number }): string {
  return join(cardDir(root, run.repository, run.cardKey), String(run.n));
}
