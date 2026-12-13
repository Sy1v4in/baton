import type { ReactNode } from "react";
import { useRunList } from "@/api/run-list";
import { SectionHead } from "@/components/Panel";
import { RunTable } from "@/components/RunTable";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** The home page's recent-runs table: every recorded run, newest first, as recorded when the page loaded. */
export function RecentRuns() {
  const state = useRunList();
  return (
    <section>
      <SectionHead
        index="02"
        title="Recent runs"
        aside={state.status === "ok" && `${state.data.runs.length} ${state.data.runs.length === 1 ? "run" : "runs"}`}
      />
      <Card className="gap-0 py-0">
        {state.status === "loading" && <Note>Loading the runs…</Note>}
        {state.status === "error" && <Note tone="error">Could not load the runs: {state.error.message}</Note>}
        {state.status === "ok" &&
          (state.data.runs.length === 0 ? <Note>No run is recorded yet.</Note> : <RunTable runs={state.data.runs} />)}
      </Card>
    </section>
  );
}

function Note({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return <p className={cn("px-4 py-6 text-sm", tone === "error" ? "text-danger" : "text-muted-foreground")}>{children}</p>;
}
