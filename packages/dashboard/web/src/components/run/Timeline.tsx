import { useState } from "react";
import type { TimelineEvent } from "../../../../shared/runs.ts";
import type { StreamState } from "@/api/run-events";
import { clockTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const SOURCE_TONE: Record<TimelineEvent["source"], string> = {
  dispatcher: "text-violet-400",
  agent: "text-sky-400",
};

type SourceFilter = "all" | TimelineEvent["source"];
const SOURCE_FILTERS: SourceFilter[] = ["all", "agent", "dispatcher"];

/**
 * The run's timeline as a dense, terminal-like log: one line per event, in recorded order, filtered by source.
 * The agent's raw output lines are for debugging a harness: hidden unless asked for.
 */
export function Timeline({ events, stream, error }: { events: TimelineEvent[]; stream: StreamState; error?: string }) {
  const [source, setSource] = useState<SourceFilter>("all");
  const [raw, setRaw] = useState(false);
  const shown = events.filter((event) => (source === "all" || event.source === source) && (raw || event.kind !== "raw"));
  const rawCount = events.filter((event) => event.kind === "raw").length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-end gap-1 text-xs">
        {SOURCE_FILTERS.map((filter) => (
          <button
            key={filter}
            type="button"
            aria-pressed={source === filter}
            onClick={() => setSource(filter)}
            className={cn("rounded px-2 py-0.5 ring-1 ring-border hover:bg-muted", source === filter && "bg-muted font-medium")}
          >
            {filter}
          </button>
        ))}
        <label className="ml-2 flex items-center gap-1 text-muted-foreground">
          <input type="checkbox" checked={raw} onChange={(event) => setRaw(event.target.checked)} />
          raw lines ({rawCount})
        </label>
      </div>
      <div className="overflow-x-auto rounded-xl bg-zinc-950 p-3 font-mono text-xs leading-6 text-zinc-200 ring-1 ring-foreground/10">
        {shown.length === 0 && <div className="text-zinc-500">{events.length === 0 ? "No event recorded yet." : "No event matches the filters."}</div>}
        {shown.map((event, index) => (
          <TimelineLine key={index} event={event} />
        ))}
        <StreamLine stream={stream} error={error} />
      </div>
    </div>
  );
}

function StreamLine({ stream, error }: { stream: StreamState; error?: string }) {
  switch (stream) {
    case "closed":
      return null;
    case "connecting":
    case "live":
      return <div className="animate-pulse text-zinc-500">▍ following the run live</div>;
    case "reconnecting":
      return <div className="text-amber-400">▍ connection lost, reconnecting…</div>;
    case "failed":
      return <div className="text-red-400">▍ stopped following the run{error ? `: ${error}` : ""}. Reload the page to try again.</div>;
  }
}

function TimelineLine({ event }: { event: TimelineEvent }) {
  return (
    <div className="flex gap-3 whitespace-pre-wrap">
      <span className="shrink-0 text-zinc-500" title={event.at}>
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
        <span className="text-amber-300">{event.tool ?? "tool"}</span>(<span className="text-zinc-300">{event.text}</span>)
      </span>
    );
  }
  if (event.kind === "raw") return <span className="min-w-0 break-all text-zinc-600">{event.text}</span>;
  return <span className={cn("min-w-0 break-words", event.source === "dispatcher" && "text-violet-300")}>{event.text}</span>;
}
