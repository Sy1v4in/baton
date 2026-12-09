import type { CardVerdict, DispatcherStatus } from "@kanban-agents/dispatcher-records/schemas";

export type { CardVerdict, DispatcherStatus } from "@kanban-agents/dispatcher-records/schemas";

/** `stale` once the dispatcher has not ticked for more than two poll intervals: it stopped or is stuck. */
export type BoardLiveness = "alive" | "stale";

/** The ignored cards sharing one reason; the panel shows the reason and the count, folded. */
export type IgnoredGroup = { reason: string; count: number; cards: CardVerdict[] };

/** One board's panel: its dispatcher status, its derived liveness, and its cards grouped by verdict. */
export type BoardStatus = Omit<DispatcherStatus, "verdicts"> & {
  liveness: BoardLiveness;
  running: CardVerdict[];
  waiting: CardVerdict[];
  /** Ignored cards grouped by reason, reasons in alphabetical order. */
  ignored: IgnoredGroup[];
};

/** `GET /api/boards`, and every message of `GET /api/boards/events`: every board, sorted by board id. */
export type BoardsResponse = { boards: BoardStatus[] };
