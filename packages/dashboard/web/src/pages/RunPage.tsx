import type { RunDetail } from "../../../shared/runs.ts";
import { ApiRequestError } from "@/api/client";
import { useLiveRun } from "@/api/run-events";
import { useRun } from "@/api/runs";
import { Mono } from "@/components/Mono";
import { PageMessage } from "@/components/PageMessage";
import { RunHeader } from "@/components/run/RunHeader";
import { Timeline } from "@/components/run/Timeline";

/** `/runs/<run id>`: the run's header, then its timeline, both following the run live until it closes. */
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
  return <LiveRunView id={id} detail={state.data} />;
}

function LiveRunView({ id, detail }: { id: string; detail: RunDetail }) {
  const { run, timeline, stream, error } = useLiveRun(id, detail);
  return (
    <div className="space-y-4">
      {/* Judged when the page loaded; once the stream brings the run's closure, the badge shows its outcome. */}
      <RunHeader run={run} presumedInterrupted={detail.presumedInterrupted} />
      <Timeline events={timeline} stream={stream} error={error} />
    </div>
  );
}
