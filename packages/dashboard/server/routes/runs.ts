import { type DispatcherStatus, isStale, type RecordsReader, type RunRecord } from "@kanban-agents/dispatcher-records";
import type { RunDetail, RunList, RunTranscript } from "../../shared/runs.ts";
import { type Route, type RouteContext, sendError, sendJson } from "../http.ts";

/** A run id is `<owner>/<repo>/<card-key>/<n>`: four path segments. */
const RUN = "/api/runs/:owner/:repo/:cardKey/:n";

export const runRoutes: Route[] = [
  { method: "GET", path: "/api/runs", handle: listRuns },
  { method: "GET", path: RUN, handle: getRun },
  { method: "GET", path: `${RUN}/transcript`, handle: getTranscript },
];

export function runIdOf(params: Record<string, string>): string {
  return `${params.owner}/${params.repo}/${params.cardKey}/${params.n}`;
}

/** `?repository=<owner/repo>&cardKey=<card-key>`, each optional: both name one card. */
async function listRuns({ url, reader, response }: RouteContext): Promise<void> {
  const repository = url.searchParams.get("repository") ?? undefined;
  const cardKey = url.searchParams.get("cardKey") ?? undefined;
  sendJson(response, 200, { runs: await reader.listRuns({ repository, cardKey }) } satisfies RunList);
}

async function getRun({ params, reader, response, log, now }: RouteContext): Promise<void> {
  const id = runIdOf(params);
  let recorded: Awaited<ReturnType<RecordsReader["readRun"]>>;
  try {
    recorded = await reader.readRun(id);
  } catch (error) {
    // The reader refuses a run file it cannot parse: name the run, keep serving the others.
    log(`run ${id}: unreadable records: ${(error as Error).message}`);
    sendError(response, 500, `the records of run ${id} are unreadable`);
    return;
  }
  if (recorded === null) {
    sendError(response, 404, `no run ${id}`);
    return;
  }
  const detail: RunDetail = { ...recorded, presumedInterrupted: await presumedInterrupted(reader, recorded.run, now(), log) };
  sendJson(response, 200, detail);
}

async function getTranscript({ params, reader, response, log }: RouteContext): Promise<void> {
  const id = runIdOf(params);
  let found: Awaited<ReturnType<RecordsReader["readTranscript"]>>;
  try {
    found = await reader.readTranscript(id);
  } catch (error) {
    log(`run ${id}: unreadable records: ${(error as Error).message}`);
    sendError(response, 500, `the records of run ${id} are unreadable`);
    return;
  }
  if (found === null) {
    sendError(response, 404, `no run ${id}`);
    return;
  }
  if (found.run.outcome !== undefined && found.run.redactedWithRunSecrets !== true) {
    // The run's own secrets (its IAP bearer) died with the dispatcher: its transcript may hold them in clear.
    sendError(
      response,
      409,
      `the transcript of run ${id} is withheld: the dispatcher stopped while the run was open, ` +
        "so it was never redacted with the run's own secrets",
    );
    return;
  }
  const body: RunTranscript =
    found.transcript !== null
      ? { status: "available", transcript: found.transcript }
      : found.run.outcome === undefined
        ? { status: "running" }
        : { status: "none" };
  sendJson(response, 200, body);
}

/**
 * An open run nobody is running any more: its board's dispatcher stopped ticking (or never wrote a status), so
 * the run will only be closed as interrupted at the dispatcher's next start.
 */
async function presumedInterrupted(reader: RecordsReader, run: RunRecord, nowMs: number, log: (line: string) => void): Promise<boolean> {
  if (run.outcome !== undefined) return false;
  let status: DispatcherStatus | null;
  try {
    status = await reader.readStatus(run.boardId);
  } catch (error) {
    // An unreadable status vouches for no dispatcher.
    log(`board ${run.boardId}: unreadable dispatcher status: ${(error as Error).message}`);
    status = null;
  }
  return status === null || isStale(status, nowMs);
}
