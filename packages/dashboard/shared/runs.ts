import type { RunRecord, TimelineEvent } from "@kanban-agents/dispatcher-records/schemas";

export type { RunOutcome, RunRecord, TimelineEvent } from "@kanban-agents/dispatcher-records/schemas";

/** `GET /api/runs/<run id>`: the run's metadata and its timeline, as recorded when the request was served. */
export type RunDetail = { run: RunRecord; timeline: TimelineEvent[] };
