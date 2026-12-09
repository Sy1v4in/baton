import type { ReactNode } from "react";
import { useRunList } from "@/api/run-list";
import { RunTable } from "@/components/RunTable";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** The home page's recent-runs table: every recorded run, newest first, as recorded when the page loaded. */
export function RecentRuns() {
  const state = useRunList();
  return (
    <Card className="gap-0 py-0">
      <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">Recent runs</h2>
      {state.status === "loading" && <Note>Loading the runs…</Note>}
      {state.status === "error" && <Note tone="error">Could not load the runs: {state.error.message}</Note>}
      {state.status === "ok" &&
        (state.data.runs.length === 0 ? <Note>No run is recorded yet.</Note> : <RunTable runs={state.data.runs} />)}
    </Card>
  );
}

function Note({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return <p className={cn("px-4 py-6 text-sm", tone === "error" ? "text-destructive" : "text-muted-foreground")}>{children}</p>;
}
