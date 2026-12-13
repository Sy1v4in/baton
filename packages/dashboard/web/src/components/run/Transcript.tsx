import type { ReactNode } from "react";
import { ApiRequestError } from "@/api/client";
import { useTranscript } from "@/api/transcript";
import { PanelTitlebar } from "@/components/Panel";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The harness's own session file for the run, as kept once the run is over: one JSON entry per line, shown as
 * is. Tool results and reasoning live here rather than on the timeline.
 */
export function Transcript({ id }: { id: string }) {
  const state = useTranscript(id);
  if (state.status === "loading") return <TranscriptBox muted>Loading the transcript…</TranscriptBox>;
  if (state.status === "error") {
    // 409: the server withholds a transcript it cannot vouch is redacted, and says why.
    if (state.error instanceof ApiRequestError && state.error.status === 409) return <TranscriptBox muted>{state.error.message}.</TranscriptBox>;
    return <TranscriptBox error>Could not load the transcript: {state.error.message}</TranscriptBox>;
  }
  switch (state.data.status) {
    case "running":
      return <TranscriptBox muted>The run is still going: its transcript is available once it is over.</TranscriptBox>;
    case "none":
      return <TranscriptBox muted>This run left no transcript: its agent stopped before its session was captured.</TranscriptBox>;
    case "available": {
      const lines = state.data.transcript.split("\n").filter((line) => line !== "");
      return (
        <TranscriptBox count={lines.length}>
          {lines.map((line, index) => (
            <div key={index} className="flex gap-3 rounded px-2 hover:bg-surface-2/50">
              <span className="w-10 shrink-0 text-right text-dim/70 tabular-nums select-none">{index + 1}</span>
              <span className="min-w-0 break-all whitespace-pre-wrap">{line}</span>
            </div>
          ))}
        </TranscriptBox>
      );
    }
  }
}

function TranscriptBox({ children, count, muted, error }: { children: ReactNode; count?: number; muted?: boolean; error?: boolean }) {
  return (
    <Card className="gap-0 py-0">
      <PanelTitlebar>
        <span className="text-foreground">transcript</span>
        {count !== undefined && <span className="text-dim tabular-nums">{count} entries</span>}
      </PanelTitlebar>
      <div
        className={cn(
          "overflow-x-auto bg-ink px-2 py-3 font-mono text-xs leading-6",
          error ? "px-4 text-danger" : muted ? "px-4 text-dim" : "text-foreground/90",
        )}
      >
        {children}
      </div>
    </Card>
  );
}
