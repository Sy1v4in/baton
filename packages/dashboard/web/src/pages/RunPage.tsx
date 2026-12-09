import { ApiRequestError } from "@/api/client";
import { useRun } from "@/api/runs";
import { Mono } from "@/components/Mono";
import { PageMessage } from "@/components/PageMessage";
import { RunHeader } from "@/components/run/RunHeader";
import { Timeline } from "@/components/run/Timeline";

/** `/runs/<run id>`: the run's header, then its timeline as recorded when the page loaded. */
export function RunPage({ id }: { id: string }) {
  const state = useRun(id);
  if (state.status === "loading") return <PageMessage title="Loading the run…" />;
  if (state.status === "error") {
    if (state.error instanceof ApiRequestError && state.error.status === 404) {
      return (
        <PageMessage title="No such run">
          No run <Mono>{id}</Mono> is recorded.
        </PageMessage>
      );
    }
    return (
      <PageMessage title="Could not load the run" tone="error">
        {state.error.message}
      </PageMessage>
    );
  }
  const { run, timeline } = state.data;
  return (
    <div className="space-y-4">
      <RunHeader run={run} />
      <Timeline events={timeline} open={run.outcome === undefined} />
    </div>
  );
}
