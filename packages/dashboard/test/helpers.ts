import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type NewRun, type NewStatus, type BoardId, type CardKey, type Repository, RecordsWriter } from "@baton/dispatcher-records";
import { afterEach } from "vitest";
import { type Dashboard, startDashboard } from "../server/server.ts";

export type TestDashboard = Dashboard & {
  /** Seeds the records the dashboard reads, as the dispatcher would. */
  writer: RecordsWriter;
  recordsDir: string;
  /** Every line the server logged, in order. */
  logs: string[];
  /** GET on the dashboard; `host` overrides the Host header (the server's own by default, none when ""). */
  get(path: string, options?: { host?: string }): Promise<Response>;
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

/** A dashboard on a free port over a fresh records directory, closed and removed after the test. */
export async function dashboard(options: { staticDir?: string; now?: () => number } = {}): Promise<TestDashboard> {
  const recordsDir = await mkdtemp(join(tmpdir(), "kanban-dashboard-"));
  const logs: string[] = [];
  const server = await startDashboard({
    recordsDir,
    port: 0,
    staticDir: options.staticDir,
    now: options.now,
    // Streams look for new records often, so a test never waits long for them.
    followIntervalMs: 10,
    log: (line) => logs.push(line),
  });
  cleanups.push(async () => {
    await server.close();
    await rm(recordsDir, { recursive: true, force: true });
  });
  return {
    ...server,
    writer: new RecordsWriter({ dir: recordsDir }),
    recordsDir,
    logs,
    get: (path, { host } = {}) => get(`${server.url}${path}`, host),
  };
}

/** node:http rather than fetch, which does not let a caller set the Host header. */
function get(url: string, host?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const options = host === undefined ? {} : { setHost: false, headers: host === "" ? {} : { host } };
    const req = request(url, options, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (typeof value === "string") headers.set(name, value);
        }
        resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers }));
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/** A dispatcher writing statuses into the dashboard's records at the time `now` gives, as process `pid`. */
export function dispatcherAt(server: TestDashboard, now: () => number, pid = 4242): RecordsWriter {
  return new RecordsWriter({ dir: server.recordsDir, host: "devbox", pid, now: () => new Date(now()) });
}

export function newStatus(overrides: Partial<NewStatus> = {}): NewStatus {
  return {
    boardId: "linear:MEN" as BoardId,
    repositories: ["acme/menu" as Repository],
    pollIntervalMs: 30_000,
    slots: { used: 0, max: 2 },
    baseFetch: "ok",
    verdicts: [],
    ...overrides,
  };
}

export function newRun(overrides: Partial<NewRun> = {}): NewRun {
  return {
    repository: "acme/menu" as Repository,
    cardKey: "MEN-1" as CardKey,
    cardTitle: "Add the endpoint",
    cardUrl: "https://linear.app/acme/issue/MEN-1",
    boardId: "linear:MEN" as BoardId,
    role: "builder",
    harness: "claude",
    model: "sonnet",
    target: "local",
    branch: "agent/men-1",
    ...overrides,
  };
}
