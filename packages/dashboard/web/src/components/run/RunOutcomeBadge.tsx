import type { RunOutcome } from "../../../../shared/runs.ts";
import { Pill, type Tone } from "@/components/Pill";

const OUTCOME_TONE: Record<RunOutcome, Tone> = {
  done: "ok",
  blocked: "attention",
  failed: "danger",
  stopped: "dim",
  interrupted: "dispatcher",
};

/**
 * The run outcome, or `running` for a run the dispatcher has not closed, or `presumed interrupted` when the server
 * judged that nobody runs that open run any more (its board's dispatcher stopped ticking).
 */
export function RunOutcomeBadge({ outcome, presumedInterrupted = false }: { outcome: RunOutcome | undefined; presumedInterrupted?: boolean }) {
  if (outcome === undefined && presumedInterrupted) {
    return (
      <Pill tone={OUTCOME_TONE.interrupted} title="The board's dispatcher stopped ticking: nobody runs this agent any more">
        presumed interrupted
      </Pill>
    );
  }
  if (outcome === undefined) {
    return (
      <Pill tone="live">
        <span className="size-1.5 animate-pulse rounded-full bg-live" />
        running
      </Pill>
    );
  }
  return <Pill tone={OUTCOME_TONE[outcome]}>{outcome}</Pill>;
}
