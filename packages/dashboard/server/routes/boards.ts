import { setTimeout as sleep } from "node:timers/promises";
import { type CardVerdict, type DispatcherStatus, isStale, type RecordsReader } from "@kanban-agents/dispatcher-records";
import type { BoardStatus, BoardsResponse, IgnoredGroup } from "../../shared/boards.ts";
import { type Route, type RouteContext, sendError, sendJson } from "../http.ts";

/** How long a browser waits before reconnecting a dropped stream. */
const RETRY_MS = 1000;

export const boardRoutes: Route[] = [
  { method: "GET", path: "/api/boards", handle: getBoards },
  { method: "GET", path: "/api/boards/events", handle: followBoards },
];

/** Every board as its panel shows it, judged at `nowMs`. */
export async function boardsAt(reader: RecordsReader, nowMs: number): Promise<BoardsResponse> {
  return { boards: (await reader.listStatuses()).map((status) => boardStatus(status, nowMs)) };
}

function boardStatus({ verdicts, ...status }: DispatcherStatus, nowMs: number): BoardStatus {
  return {
    ...status,
    liveness: isStale(status, nowMs) ? "stale" : "alive",
    running: verdicts.filter((card) => card.verdict === "running"),
    waiting: verdicts.filter((card) => card.verdict === "waiting"),
    ignored: byReason(verdicts.filter((card) => card.verdict === "ignored")),
  };
}

/** One group per reason, in alphabetical order so a panel's groups never swap places between ticks. */
function byReason(cards: CardVerdict[]): IgnoredGroup[] {
  const groups = new Map<string, CardVerdict[]>();
  for (const card of cards) {
    const reason = card.reason ?? "no reason given";
    groups.set(reason, [...(groups.get(reason) ?? []), card]);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([reason, grouped]) => ({ reason, count: grouped.length, cards: grouped }));
}

async function getBoards({ reader, response, now, log }: RouteContext): Promise<void> {
  let boards: BoardsResponse;
  try {
    boards = await boardsAt(reader, now());
  } catch (error) {
    log(`dispatcher statuses: unreadable records: ${(error as Error).message}`);
    sendError(response, 500, "the dispatcher statuses are unreadable");
    return;
  }
  sendJson(response, 200, boards);
}

/**
 * Streams every board at once, then again whenever anything a panel shows changes: a new dispatcher status, or a
 * board turning stale, which no file announces since a dead dispatcher writes nothing. Each message carries every
 * board, so a client never merges anything and a reconnect needs no resume point.
 */
async function followBoards({ response, reader, now, log, followIntervalMs }: RouteContext): Promise<void> {
  const hungUp = new AbortController();
  response.on("close", () => hungUp.abort());
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
  response.write(`retry: ${RETRY_MS}\n\n`);
  let sent: string | undefined;
  let failure: string | undefined;
  try {
    while (!hungUp.signal.aborted) {
      try {
        const payload = JSON.stringify(await boardsAt(reader, now()));
        failure = undefined;
        if (payload !== sent && !hungUp.signal.aborted) {
          response.write(`data: ${payload}\n\n`);
          sent = payload;
        }
      } catch (error) {
        // A status caught mid-write by another tool, or corrupt: say it once, keep the last boards on screen.
        const message = (error as Error).message;
        if (message !== failure) log(`dispatcher statuses: unreadable records: ${message}`);
        failure = message;
      }
      await sleep(followIntervalMs, undefined, { signal: hungUp.signal });
    }
  } catch (error) {
    if (!hungUp.signal.aborted) throw error;
  }
  response.end();
}
