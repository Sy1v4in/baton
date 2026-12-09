import type { RunDetail, RunList } from "../../shared/runs.ts";
import { type Route, type RouteContext, sendError, sendJson } from "../http.ts";

/** A run id is `<owner>/<repo>/<card-key>/<n>`: four path segments. */
const RUN = "/api/runs/:owner/:repo/:cardKey/:n";

export const runRoutes: Route[] = [
  { method: "GET", path: "/api/runs", handle: listRuns },
  { method: "GET", path: RUN, handle: getRun },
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

async function getRun({ params, reader, response, log }: RouteContext): Promise<void> {
  const id = runIdOf(params);
  let detail: RunDetail | null;
  try {
    detail = await reader.readRun(id);
  } catch (error) {
    // The reader refuses a run file it cannot parse: name the run, keep serving the others.
    log(`run ${id}: unreadable records: ${(error as Error).message}`);
    sendError(response, 500, `the records of run ${id} are unreadable`);
    return;
  }
  if (detail === null) {
    sendError(response, 404, `no run ${id}`);
    return;
  }
  sendJson(response, 200, detail);
}
