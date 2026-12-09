import type { ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { ApiError } from "../../shared/api.ts";
import type { RunEventName } from "../../shared/runs.ts";
import { type Route, type RouteContext, sendError } from "../http.ts";
import { runIdOf } from "./runs.ts";

/** How long a browser waits before reconnecting a dropped stream. */
const RETRY_MS = 1000;

export const runEventRoutes: Route[] = [{ method: "GET", path: "/api/runs/:owner/:repo/:cardKey/:n/events", handle: followRun }];

/**
 * Follows a run's timeline file (ADR 0006: the dashboard tails what the dispatcher writes) and streams what
 * gets appended, then the run's closure. Each message's id is the timeline offset after it, so a client that
 * reconnects with `Last-Event-ID` resumes exactly where it stopped. The first connection starts from
 * `?offset=` (the one the run's detail gave), or from the start.
 */
async function followRun({ request, response, url, params, reader, log, followIntervalMs }: RouteContext): Promise<void> {
  const id = runIdOf(params);
  const lastEventId = request.headers["last-event-id"];
  const given = (Array.isArray(lastEventId) ? lastEventId[0] : lastEventId) ?? url.searchParams.get("offset") ?? "0";
  if (!/^\d+$/.test(given)) {
    sendError(response, 400, `offset must be a non-negative integer, got "${given}"`);
    return;
  }
  let offset = Number(given);
  try {
    if ((await reader.readRunRecord(id)) === null) {
      sendError(response, 404, `no run ${id}`);
      return;
    }
  } catch (error) {
    log(`run ${id}: unreadable records: ${(error as Error).message}`);
    sendError(response, 500, `the records of run ${id} are unreadable`);
    return;
  }

  const hungUp = new AbortController();
  // Fires when the client hangs up (or once the stream is over).
  response.on("close", () => hungUp.abort());
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  response.write(`retry: ${RETRY_MS}\n\n`);
  try {
    while (!hungUp.signal.aborted) {
      // The record first: a run is closed after its last event, so a closed record means the timeline is complete.
      const run = await reader.readRunRecord(id);
      const chunk = await reader.readTimeline(id, offset);
      if (hungUp.signal.aborted) break;
      if (chunk.events.length > 0) {
        offset = chunk.offset;
        send(response, "timeline", offset, chunk.events);
      }
      if (run?.outcome !== undefined) {
        send(response, "closed", offset, run);
        break;
      }
      await sleep(followIntervalMs, undefined, { signal: hungUp.signal });
    }
  } catch (error) {
    if (!hungUp.signal.aborted) {
      log(`run ${id}: unreadable records: ${(error as Error).message}`);
      send(response, "failed", offset, { error: `the records of run ${id} are unreadable` } satisfies ApiError);
    }
  }
  response.end();
}

function send(response: ServerResponse, event: RunEventName, offset: number, data: unknown): void {
  response.write(`event: ${event}\nid: ${offset}\ndata: ${JSON.stringify(data)}\n\n`);
}
