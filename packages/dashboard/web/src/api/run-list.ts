import type { RunList } from "../../../shared/runs.ts";
import { type ApiState, useApi } from "./client.ts";

/** Which runs to list: all of them, or one card's (both fields set). */
export type RunListFilter = { repository?: string; cardKey?: string };

export function runListPath(filter: RunListFilter = {}): string {
  const query = new URLSearchParams();
  if (filter.repository !== undefined) query.set("repository", filter.repository);
  if (filter.cardKey !== undefined) query.set("cardKey", filter.cardKey);
  const search = query.toString();
  return search === "" ? "/api/runs" : `/api/runs?${search}`;
}

/** The recorded runs matching `filter`, newest first, as recorded when the page loaded. */
export function useRunList(filter: RunListFilter = {}): ApiState<RunList> {
  return useApi<RunList>(runListPath(filter));
}
