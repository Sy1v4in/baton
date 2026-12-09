import type { TimelineEvent } from "../../../../shared/runs.ts";
import { clockTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const SOURCE_TONE: Record<TimelineEvent["source"], string> = {
  dispatcher: "text-violet-400",
  agent: "text-sky-400",
};

/** The run's timeline as a dense, terminal-like log: one line per event, in recorded order. */
export function Timeline({ events, open }: { events: TimelineEvent[]; open: boolean }) {
  return (
    <div className="overflow-x-auto rounded-xl bg-zinc-950 p-3 font-mono text-xs leading-6 text-zinc-200 ring-1 ring-foreground/10">
      {events.length === 0 && <div className="text-zinc-500">No event recorded yet.</div>}
      {events.map((event, index) => (
        <TimelineLine key={index} event={event} />
      ))}
      {open && <div className="text-zinc-500">▍ run in progress: reload for newer events</div>}
    </div>
  );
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
  if (event.kind === "raw") return <span className="min-w-0 break-words text-zinc-600">{event.text}</span>;
  return <span className={cn("min-w-0 break-words", event.source === "dispatcher" && "text-violet-300")}>{event.text}</span>;
}
