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
  });

export const cardKeySchema = segment;

export const runOutcomeSchema = z.enum(["done", "blocked", "failed", "stopped", "interrupted"]);
export type RunOutcome = z.infer<typeof runOutcomeSchema>;

export const sandboxTargetSchema = z.enum(["local", "cloud"]);

/** A run's metadata, rewritten when the run opens and when it closes. */
export const runRecordSchema = z.object({
  /** `<owner>/<repo>/<card-key>/<n>`. */
  id: z.string(),
  repository: repositorySchema,
  cardKey: cardKeySchema,
  cardTitle: z.string(),
  cardUrl: z.string().optional(),
  boardId: z.string(),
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
