import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type NewRun, RecordsWriter } from "@kanban-agents/dispatcher-records";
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
export async function dashboard(options: { staticDir?: string } = {}): Promise<TestDashboard> {
  const recordsDir = await mkdtemp(join(tmpdir(), "kanban-dashboard-"));
  const logs: string[] = [];
  // Streams look for new records often, so a test never waits long for them.
  const server = await startDashboard({
    recordsDir,
    port: 0,
    staticDir: options.staticDir,
    log: (line) => logs.push(line),
    followIntervalMs: 10,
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

export function newRun(overrides: Partial<NewRun> = {}): NewRun {
  return {
    repository: "acme/menu",
    cardKey: "MEN-1",
    cardTitle: "Add the endpoint",
    cardUrl: "https://linear.app/acme/issue/MEN-1",
    boardId: "linear:MEN",
    role: "builder",
    harness: "claude",
    model: "sonnet",
    target: "local",
    branch: "agent/men-1",
    ...overrides,
  };
}
