import type { RunDetail } from "../../../shared/runs.ts";
import { encodeSegments } from "../links.ts";
import { type ApiState, useApi } from "./client.ts";

export function runPath(id: string): string {
  return `/api/runs/${encodeSegments(id)}`;
}

/** The run's metadata and timeline as recorded when the page loaded. */
export function useRun(id: string): ApiState<RunDetail> {
  return useApi<RunDetail>(runPath(id));
}
