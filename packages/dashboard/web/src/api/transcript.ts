import type { RunTranscript } from "../../../shared/runs.ts";
import { type ApiState, useApi } from "./client.ts";
import { runPath } from "./runs.ts";

/** The run's transcript as the server has it now; remount the caller to ask again (once the run closes). */
export function useTranscript(id: string): ApiState<RunTranscript> {
  return useApi<RunTranscript>(`${runPath(id)}/transcript`);
}
