import type { RunRecord, TimelineEvent } from "@kanban-agents/dispatcher-records/schemas";

export type { RunOutcome, RunRecord, TimelineEvent } from "@kanban-agents/dispatcher-records/schemas";

/**
 * `GET /api/runs/<run id>`: the run's metadata and its timeline, as recorded when the request was served.
 * `offset` is where the run's event stream picks up from (`/events?offset=<offset>`), so nothing is sent twice.
 */
export type RunDetail = {
  run: RunRecord;
  timeline: TimelineEvent[];
  offset: number;
  /** An open run whose board's dispatcher has stopped ticking: nobody runs it, whatever its record says. */
  presumedInterrupted: boolean;
};

/**
 * `GET /api/runs/<run id>/events` (Server-Sent Events). Each message's `id` is the timeline offset after it,
 * which `EventSource` sends back as `Last-Event-ID` when it reconnects.
 *
 * - `timeline`: data is a `TimelineEvent[]` appended since the previous message.
 * - `closed`: data is the closed `RunRecord`; the server then ends the stream, and the client must close its
 *   `EventSource`, or it would reconnect.
 * - `failed`: data is an `ApiError`; the run's records became unreadable and the server ends the stream.
 */
export type RunEventName = "timeline" | "closed" | "failed";

/** `GET /api/runs`: run metadata without timelines, newest first. Runs whose records are unreadable are left out. */
export type RunList = { runs: RunRecord[] };
