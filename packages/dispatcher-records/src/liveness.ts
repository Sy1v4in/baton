import type { DispatcherStatus } from "./schemas.ts";

/** How many poll intervals without a tick make a dispatcher stopped or stuck. */
export const STALE_AFTER_POLL_INTERVALS = 2;

/**
 * A status not rewritten for more than two poll intervals: its dispatcher stopped or is stuck. The board guard
 * (writer) and the dashboard's liveness (server) both judge by it, so they never disagree on a board.
 */
export function isStale(status: Pick<DispatcherStatus, "lastTickAt" | "pollIntervalMs">, nowMs: number): boolean {
  return nowMs - Date.parse(status.lastTickAt) > STALE_AFTER_POLL_INTERVALS * status.pollIntervalMs;
}
