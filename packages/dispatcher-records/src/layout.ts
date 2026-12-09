import { homedir } from "node:os";
import { join } from "node:path";
import { cardKeySchema, repositorySchema } from "./schemas.ts";

/**
 * Where the records live under the records directory. Only the writer and the reader know it:
 *
 * ```
 * runs/<owner>/<repo>/<card-key>/<n>/run.json        metadata, rewritten on open and close
 * runs/<owner>/<repo>/<card-key>/<n>/timeline.jsonl  one event per line, append-only
 * runs/<owner>/<repo>/<card-key>/<n>/sandcastle.log   Sandcastle's own log of the run
 * status/<board-id>.json                             one board's dispatcher status, rewritten every tick
 * ```
 */
export const RUN_FILE = "run.json";
export const TIMELINE_FILE = "timeline.jsonl";
export const SANDCASTLE_LOG_FILE = "sandcastle.log";

export function statusDir(root: string): string {
  return join(root, "status");
}

/** A board id holds `:` and `/` (`github:acme/projects/3`): encoded, it is a single file name that cannot escape. */
export function statusFile(root: string, boardId: string): string {
  return join(statusDir(root), `${encodeURIComponent(boardId)}.json`);
}

/** `$XDG_DATA_HOME/kanban-agents`, else `~/.local/share/kanban-agents`: outside any repository, so a `git clean` keeps it. */
export function defaultRecordsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "kanban-agents");
}

export function runsDir(root: string): string {
  return join(root, "runs");
}

/** The directory holding every run of one card. Refuses a repository or key that would escape the records. */
export function cardDir(root: string, repository: string, cardKey: string): string {
  const [owner, repo] = repositorySchema.parse(repository).split("/") as [string, string];
  return join(runsDir(root), owner, repo, cardKeySchema.parse(cardKey));
}

export function runId(repository: string, cardKey: string, n: number): string {
  return `${repository}/${cardKey}/${n}`;
}

/** The run's directory, or null when `id` is not a well-formed `<owner>/<repo>/<card-key>/<n>`. */
export function runDirOf(root: string, id: string): string | null {
  const parts = id.split("/");
  if (parts.length !== 4) return null;
  const [owner, repo, cardKey, n] = parts as [string, string, string, string];
  if (!/^[1-9]\d*$/.test(n)) return null;
  const repository = `${owner}/${repo}`;
  if (!repositorySchema.safeParse(repository).success || !cardKeySchema.safeParse(cardKey).success) return null;
  return join(cardDir(root, repository, cardKey), n);
}
