import { fileURLToPath } from "node:url";
import { defaultRecordsDir } from "@kanban-agents/dispatcher-records";
import { startDashboard } from "./server.ts";

const DEFAULT_PORT = 4300;

function portFrom(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`DASHBOARD_PORT must be a port number (1-65535), got "${value}"`);
  }
  return port;
}

try {
  const recordsDir = process.env.RECORDS_DIR || defaultRecordsDir(process.env);
  const dashboard = await startDashboard({
    recordsDir,
    port: portFrom(process.env.DASHBOARD_PORT),
    staticDir: fileURLToPath(new URL("../dist", import.meta.url)),
  });
  console.log(`Dashboard on ${dashboard.url}, reading ${recordsDir}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      dashboard.close().then(() => process.exit(0), () => process.exit(1));
    });
  }
} catch (error) {
  console.error(`Dashboard failed to start: ${(error as Error).message}`);
  process.exit(1);
}
