import type { RunTranscript } from "../../../shared/runs.ts";
import { type ApiState, useApi } from "./client.ts";
import { runApiPath } from "./runs.ts";

/** The run's transcript as the server has it now; remount the caller to ask again (once the run closes). */
export function useTranscript(id: string): ApiState<RunTranscript> {
  return useApi<RunTranscript>(`${runApiPath(id)}/transcript`);
}
