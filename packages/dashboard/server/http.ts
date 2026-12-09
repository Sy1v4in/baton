import type { IncomingMessage, ServerResponse } from "node:http";
import type { RecordsReader } from "@kanban-agents/dispatcher-records";
import type { ApiError } from "../shared/api.ts";

/** What a route handler gets: the request, its response, its decoded path parameters and the records reader. */
export type RouteContext = {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  params: Record<string, string>;
  reader: RecordsReader;
  log: (line: string) => void;
  /** The current time in epoch milliseconds: every liveness judgement uses it. */
  now: () => number;
  /** How often a stream (SSE) looks for new records. */
  followIntervalMs: number;
};

/**
 * One API endpoint. `path` is matched segment by segment: a literal matches itself, `:name` matches any one
 * non-empty segment (percent-decoded into `params.name`), and the segment counts must be equal.
 */
export type Route = {
  method: "GET";
  path: string;
  handle: (context: RouteContext) => Promise<void> | void;
};

/** The route's parameters when `pathname` matches its path, else null. Throws `URIError` on bad percent-encoding. */
export function matchPath(path: string, pathname: string): Record<string, string> | null {
  const expected = path.split("/");
  const actual = pathname.split("/");
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of expected.entries()) {
    const segment = actual[index] as string;
    if (part.startsWith(":")) {
      if (segment === "") return null;
      params[part.slice(1)] = decodeURIComponent(segment);
    } else if (part !== segment) {
      return null;
    }
  }
  return params;
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  response.end(payload);
}

export function sendError(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, { error: message } satisfies ApiError);
}
