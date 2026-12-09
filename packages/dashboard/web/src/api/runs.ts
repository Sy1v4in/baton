import { runPath } from "@kanban-agents/dispatcher-records/schemas";
import type { RunDetail } from "../../../shared/runs.ts";
import { type ApiState, useApi } from "./client.ts";

/** The run's API path: its page's path (the one run links on cards point to) under `/api`. */
export function runApiPath(id: string): string {
  return `/api${runPath(id)}`;
}

/** The run's metadata and timeline as recorded when the page loaded. */
export function useRun(id: string): ApiState<RunDetail> {
  return useApi<RunDetail>(runApiPath(id));
}
