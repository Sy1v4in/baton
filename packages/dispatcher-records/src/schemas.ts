import { z } from "zod";

/** One path segment of a run id: never empty, never `.` or `..`, never a separator, so an id cannot escape the records. */
const segment = z
  .string()
  .min(1)
  .refine((value) => value !== "." && value !== ".." && !/[/\\\0]/.test(value), { message: "must be a single path segment" });

/** `owner/repo`. */
export const repositorySchema = z
  .string()
  .refine((value) => value.split("/").length === 2 && value.split("/").every((part) => segment.safeParse(part).success), {
    message: "must be owner/repo",
  })
  .brand("Repository");
export type Repository = z.infer<typeof repositorySchema>;

export const cardKeySchema = segment.brand("CardKey");
export type CardKey = z.infer<typeof cardKeySchema>;

/** `github:<owner>/projects/<number>` or `linear:<teamKey>`. */
export const boardIdSchema = z.string().min(1).brand("BoardId");
export type BoardId = z.infer<typeof boardIdSchema>;

/** `<owner>/<repo>/<card-key>/<n>`. */
export const runIdSchema = z.string().brand("RunId");
export type RunId = z.infer<typeof runIdSchema>;

/** A run's number as a path segment: one more than the runs already recorded for its card, so never 0 nor padded. */
const RUN_NUMBER = /^[1-9]\d*$/;

export function isRunNumber(segment: string): boolean {
  return RUN_NUMBER.test(segment);
}

/** The run id `<owner>/<repo>/<card-key>/<n>`: the one place it is built. */
export function runIdOf(repository: string, cardKey: string, n: number | string): RunId {
  return `${repository}/${cardKey}/${n}` as RunId;
}

/** The parts of a well-formed run id, or null: the one place it is read, so no malformed id ever reaches a path. */
export function parseRunId(id: string): { repository: Repository; cardKey: CardKey; n: number } | null {
  const parts = id.split("/");
  if (parts.length !== 4) return null;
  const [owner, repo, cardKey, n] = parts as [string, string, string, string];
  const repository = `${owner}/${repo}`;
  const repositoryParsed = repositorySchema.safeParse(repository);
  const cardKeyParsed = cardKeySchema.safeParse(cardKey);
  if (!isRunNumber(n) || !repositoryParsed.success || !cardKeyParsed.success) return null;
  return { repository: repositoryParsed.data, cardKey: cardKeyParsed.data, n: Number(n) };
}

export { runPath } from "./run-path.ts";

const runOutcomeSchema = z.enum(["done", "blocked", "failed", "stopped", "interrupted"]);
export type RunOutcome = z.infer<typeof runOutcomeSchema>;

const sandboxTargetSchema = z.enum(["local", "cloud"]);

/** A run's metadata, rewritten when the run opens and when it closes. */
export const runRecordSchema = z.object({
  /** `<owner>/<repo>/<card-key>/<n>`. */
  id: runIdSchema,
  repository: repositorySchema,
  cardKey: cardKeySchema,
  cardTitle: z.string(),
  cardUrl: z.string().optional(),
  boardId: boardIdSchema,
  /** One more than the number of runs already recorded for the card. */
  n: z.number().int().positive(),
  role: z.string(),
  harness: z.string(),
  model: z.string(),
  target: sandboxTargetSchema,
  startedAt: z.iso.datetime(),
  /** Set with `outcome` when the run closes; an open run has neither. */
  endedAt: z.iso.datetime().optional(),
  outcome: runOutcomeSchema.optional(),
  branch: z.string(),
  commits: z.array(z.string()),
  pullRequestUrl: z.string().optional(),
  summary: z.string().optional(),
  /**
   * Set with `outcome`: whether the run's transcript and Sandcastle log were redacted with every secret of the run.
   * False when the startup sweep closed it: the secrets the run added died with its process, so its files may hold
   * them in clear. A closed run without it is treated the same way.
   */
  redactedWithRunSecrets: z.boolean().optional(),
});
export type RunRecord = z.infer<typeof runRecordSchema>;

/** One line of a run's timeline. */
export const timelineEventSchema = z.object({
  at: z.iso.datetime(),
  source: z.enum(["dispatcher", "agent"]),
  kind: z.enum(["claim", "comment", "move", "cancel", "publish", "outcome", "text", "tool", "raw"]),
  text: z.string(),
  tool: z.string().optional(),
});
export type TimelineEvent = z.infer<typeof timelineEventSchema>;

/** Why a card in a trigger state waits for the dispatcher; a refused claim carries the first line of the board's error. */
const waitingReasonSchema = z.union([z.enum(["no free slot", "base fetch failing"]), z.templateLiteral(["claim failed: ", z.string()])]);
export type WaitingReason = z.infer<typeof waitingReasonSchema>;

/** The condition of the dispatch predicate an ignored card misses: the board's four, then the dispatcher's own. */
const ignoredReasonSchema = z.enum([
  "not delegated",
  "unwatched repository",
  "Driver present",
  "assignee present",
  "sandbox target not supported by the rule's harness",
  "open blocker",
  "nested spec",
  "spec without autopilot",
  "publishing disabled",
]);
export type IgnoredReason = z.infer<typeof ignoredReasonSchema>;

/** The dispatcher's verdict on one card: why it is, or is not, moving. */
const cardVerdictSchema = z.object({
  repository: repositorySchema,
  cardKey: cardKeySchema,
  title: z.string(),
  verdict: z.enum(["running", "waiting", "ignored"]),
  /** Why a card waits or is ignored. */
  reason: z.union([waitingReasonSchema, ignoredReasonSchema]).optional(),
  /** The run of a running card, when its records could be opened. */
  runId: runIdSchema.optional(),
});
export type CardVerdict = z.infer<typeof cardVerdictSchema>;

/** What the dispatcher saw at its latest tick on one board. Rewritten every tick, never accumulated. */
export const dispatcherStatusSchema = z.object({
  /** `github:<owner>/projects/<number>` or `linear:<teamKey>`. */
  boardId: boardIdSchema,
  repositories: z.array(repositorySchema),
  /** The machine and the process of the dispatcher that wrote it. */
  host: z.string(),
  pid: z.number().int().positive(),
  lastTickAt: z.iso.datetime(),
  pollIntervalMs: z.number().positive(),
  slots: z.object({ used: z.number().int().nonnegative(), max: z.number().int().positive() }),
  /** `failed` since the latest base fetch failed: no agent starts until one succeeds. */
  baseFetch: z.enum(["ok", "failed"]),
  /** Set while polls fail: the latest failure and how many polls failed in a row. Cleared by the next successful poll. */
  lastPollFailure: z.object({ message: z.string(), count: z.number().int().positive(), at: z.iso.datetime() }).optional(),
  verdicts: z.array(cardVerdictSchema),
});
export type DispatcherStatus = z.infer<typeof dispatcherStatusSchema>;
