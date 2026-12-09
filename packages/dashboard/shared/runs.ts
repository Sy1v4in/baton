import type { RunRecord, TimelineEvent } from "@kanban-agents/dispatcher-records/schemas";

export type { RunOutcome, RunRecord, TimelineEvent } from "@kanban-agents/dispatcher-records/schemas";

/** `GET /api/runs/<run id>`: the run's metadata and its timeline, as recorded when the request was served. */
export type RunDetail = { run: RunRecord; timeline: TimelineEvent[] };

/** `GET /api/runs`: run metadata without timelines, newest first. Runs whose records are unreadable are left out. */
export type RunList = { runs: RunRecord[] };
