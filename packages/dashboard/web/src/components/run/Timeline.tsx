import { useState } from "react";
import type { TimelineEvent } from "../../../../shared/runs.ts";
import type { StreamState } from "@/api/run-events";
import { PanelTitlebar } from "@/components/Panel";
import { Card } from "@/components/ui/card";
import { clockTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const SOURCE_TONE: Record<TimelineEvent["source"], string> = {
  dispatcher: "text-dispatcher",
  agent: "text-live",
};

type SourceFilter = "all" | TimelineEvent["source"];
const SOURCE_FILTERS: SourceFilter[] = ["all", "agent", "dispatcher"];

/**
 * The run's timeline, dense and terminal-like: one line per event, in recorded order, filtered by source.
 * The agent's raw output lines are for debugging a harness: hidden unless asked for.
 */
export function Timeline({ events, stream, error }: { events: TimelineEvent[]; stream: StreamState; error?: string }) {
  const [source, setSource] = useState<SourceFilter>("all");
  const [raw, setRaw] = useState(false);
  const shown = events.filter((event) => (source === "all" || event.source === source) && (raw || event.kind !== "raw"));
  const rawCount = events.filter((event) => event.kind === "raw").length;
  return (
    <Card className="gap-0 py-0">
      <PanelTitlebar
        aside={
          <>
            <div className="flex rounded-full border border-border bg-ink/60 p-0.5" role="group" aria-label="Source">
              {SOURCE_FILTERS.map((filter) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={source === filter}
                  onClick={() => setSource(filter)}
                  className={cn(
                    "rounded-full px-2.5 py-0.5 transition-colors hover:text-foreground",
                    source === filter && "bg-live/14 text-live hover:text-live",
                  )}
                >
                  {filter}
                </button>
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 hover:text-muted-foreground">
              <input type="checkbox" className="accent-live" checked={raw} onChange={(event) => setRaw(event.target.checked)} />
              raw lines ({rawCount})
            </label>
          </>
        }
      >
        <span className="text-foreground">timeline</span>
        <span className="text-dim tabular-nums">{events.length} events</span>
      </PanelTitlebar>
      <div className="overflow-x-auto bg-ink px-2 py-3 font-mono text-xs leading-6 text-foreground/90">
        {shown.length === 0 && (
          <div className="px-2 text-dim">{events.length === 0 ? "No event recorded yet." : "No event matches the filters."}</div>
        )}
        {shown.map((event, index) => (
          <TimelineLine key={index} event={event} />
        ))}
        <StreamLine stream={stream} error={error} />
      </div>
    </Card>
  );
}

function StreamLine({ stream, error }: { stream: StreamState; error?: string }) {
  switch (stream) {
    case "closed":
      return null;
    case "connecting":
    case "live":
      return (
        <div className="flex items-center gap-2 px-2 text-dim">
          <span className="h-3.5 w-1.5 animate-pulse bg-live" aria-hidden />
          following the run live
        </div>
      );
    case "reconnecting":
      return <div className="px-2 text-attention">▍ connection lost, reconnecting…</div>;
    case "failed":
      return <div className="px-2 text-danger">▍ stopped following the run{error ? `: ${error}` : ""}. Reload the page to try again.</div>;
  }
}

function TimelineLine({ event }: { event: TimelineEvent }) {
  return (
    <div className="flex gap-3 rounded px-2 whitespace-pre-wrap hover:bg-surface-2/50">
      <span className="shrink-0 text-dim tabular-nums" title={event.at}>
        {clockTime(event.at)}
      </span>
      <span className={cn("w-20 shrink-0", SOURCE_TONE[event.source])}>{event.source}</span>
      <EventText event={event} />
    </div>
  );
}

function EventText({ event }: { event: TimelineEvent }) {
  if (event.kind === "tool") {
    return (
      <span className="min-w-0 break-words">
        <span className="text-attention">{event.tool ?? "tool"}</span>
        <span className="text-dim">(</span>
        <span className="text-muted-foreground">{event.text}</span>
        <span className="text-dim">)</span>
      </span>
    );
  }
  if (event.kind === "raw") return <span className="min-w-0 break-all text-dim/80">{event.text}</span>;
  return <span className={cn("min-w-0 break-words", event.source === "dispatcher" && "text-dispatcher/90")}>{event.text}</span>;
}
