import type { RunOutcome } from "../../../../shared/runs.ts";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const OUTCOME_TONE: Record<RunOutcome, string> = {
  done: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  blocked: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  failed: "bg-red-500/10 text-red-700 dark:text-red-400",
  stopped: "bg-muted text-muted-foreground",
  interrupted: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
};

/**
 * The run outcome, or `running` for a run the dispatcher has not closed, or `presumed interrupted` when the server
 * judged that nobody runs that open run any more (its board's dispatcher stopped ticking).
 */
export function RunOutcomeBadge({ outcome, presumedInterrupted = false }: { outcome: RunOutcome | undefined; presumedInterrupted?: boolean }) {
  if (outcome === undefined && presumedInterrupted) {
    return (
      <Badge className={cn(OUTCOME_TONE.interrupted)} title="The board's dispatcher stopped ticking: nobody runs this agent any more">
        presumed interrupted
      </Badge>
    );
  }
  if (outcome === undefined) {
    return (
      <Badge className="bg-sky-500/10 text-sky-700 dark:text-sky-400">
        <span className="size-1.5 animate-pulse rounded-full bg-sky-500" />
        running
      </Badge>
    );
  }
  return <Badge className={cn(OUTCOME_TONE[outcome])}>{outcome}</Badge>;
}
