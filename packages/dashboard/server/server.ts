import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { RecordsReader } from "@kanban-agents/dispatcher-records";
import { matchPath, type Route, sendError } from "./http.ts";
import { apiRoutes } from "./routes/index.ts";
import { serveSpa } from "./spa.ts";

/** Loopback only (ADR 0006): nobody else on the network reads the runs. */
const HOST = "127.0.0.1";

export type DashboardOptions = {
  /** The records directory the dispatcher writes (`RECORDS_DIR`). */
  recordsDir: string;
  /** `DASHBOARD_PORT`; 0 picks a free port. */
  port: number;
  /** The built SPA (Vite's output). Without it, the API still answers and the SPA's routes say how to build it. */
  staticDir?: string;
  log?: (line: string) => void;
  /** The clock liveness is judged by, in epoch milliseconds; the system clock by default. */
  now?: () => number;
  /** How often a stream (SSE) looks for new records; 500 ms by default. */
  followIntervalMs?: number;
};

export type Dashboard = {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  port: number;
  close(): Promise<void>;
};

/** Starts the read-only dashboard server over the records in `recordsDir`. */
export async function startDashboard(options: DashboardOptions): Promise<Dashboard> {
  const log = options.log ?? ((line: string) => console.error(line));
  const reader = new RecordsReader({
    dir: options.recordsDir,
    // Listings leave the run out; its own page answers 500 (routes/runs.ts) with the same log line.
    onUnreadableRun: (id, error) => log(`run ${id}: unreadable records: ${error.message}`),
  });
  const now = options.now ?? Date.now;
  const followIntervalMs = options.followIntervalMs ?? 500;
  let port = options.port;

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      log(`${request.method} ${request.url}: ${(error as Error).stack ?? String(error)}`);
      if (!response.headersSent) sendError(response, 500, "internal error");
      else response.destroy();
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // DNS rebinding: a page on evil.example resolving to 127.0.0.1 still sends `Host: evil.example`.
    const ownHosts = [`${HOST}:${port}`, `localhost:${port}`];
    if (!ownHosts.includes(request.headers.host?.toLowerCase() ?? "")) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      response.end("Refused: this dashboard only answers requests addressed to itself.\n");
      return;
    }
    // Read-only: the dashboard never changes the records.
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" });
      response.end("Method not allowed\n");
      return;
    }
    const url = new URL(request.url ?? "/", `http://${HOST}:${port}`);
    if (!url.pathname.startsWith("/api/")) {
      await serveSpa(options.staticDir, url.pathname, response);
      return;
    }
    let found: ReturnType<typeof findRoute>;
    try {
      found = findRoute(apiRoutes, url.pathname);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      sendError(response, 400, `malformed path: ${url.pathname}`);
      return;
    }
    if (found === null) {
      sendError(response, 404, `no such endpoint: ${url.pathname}`);
      return;
    }
    await found.route.handle({ request, response, url, params: found.params, reader, log, now, followIntervalMs });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;

  return {
    url: `http://${HOST}:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // Open streams (SSE) would otherwise keep close() waiting forever.
        server.closeAllConnections();
      }),
  };
}

function findRoute(routes: Route[], pathname: string): { route: Route; params: Record<string, string> } | null {
  for (const route of routes) {
    const params = matchPath(route.path, pathname);
    if (params !== null) return { route, params };
  }
  return null;
}
