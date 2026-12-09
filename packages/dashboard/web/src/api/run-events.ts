import { useEffect, useState } from "react";
import type { ApiError } from "../../../shared/api.ts";
import type { RunDetail, RunEventName, RunRecord, TimelineEvent } from "../../../shared/runs.ts";
import { runApiPath } from "./runs.ts";

/**
 * Where the page stands with the run's event stream: `connecting` then `live` while the run is open,
 * `reconnecting` while the browser retries a dropped stream, `closed` once the run is over, `failed` when the
 * server can no longer follow the run (its message in `error`).
 */
export type StreamState = "connecting" | "live" | "reconnecting" | "closed" | "failed";

export type LiveRun = { run: RunRecord; timeline: TimelineEvent[]; stream: StreamState; error?: string };

/**
 * The run as loaded, kept up to date while it is open: new timeline events are appended as the server streams
 * them, and the header picks up the closed record. `EventSource` reconnects on its own, sending the last
 * offset it received, so a dropped connection neither loses nor repeats events.
 */
export function useLiveRun(id: string, detail: RunDetail): LiveRun {
  const open = detail.run.outcome === undefined;
  const [live, setLive] = useState<LiveRun>({ run: detail.run, timeline: detail.timeline, stream: open ? "connecting" : "closed" });

  useEffect(() => {
    setLive({ run: detail.run, timeline: detail.timeline, stream: open ? "connecting" : "closed" });
    if (!open) return;
    const source = new EventSource(`${runApiPath(id)}/events?offset=${detail.offset}`);
    const on = (event: RunEventName, handle: (data: unknown) => void) =>
      source.addEventListener(event, (message) => handle(JSON.parse((message as MessageEvent<string>).data)));

    source.onopen = () => setLive((state) => ({ ...state, stream: "live" }));
    source.onerror = () => {
      // CONNECTING: the browser retries by itself. CLOSED: the server refused the stream (unknown run, error).
      const stream = source.readyState === EventSource.CLOSED ? "failed" : "reconnecting";
      setLive((state) => (state.stream === "closed" ? state : { ...state, stream }));
    };
    on("timeline", (events) => setLive((state) => ({ ...state, timeline: [...state.timeline, ...(events as TimelineEvent[])] })));
    on("closed", (run) => {
      // The server ends the stream after this message; closing first keeps the browser from reconnecting.
      source.close();
      setLive((state) => ({ ...state, run: run as RunRecord, stream: "closed" }));
    });
    on("failed", (error) => {
      source.close();
      setLive((state) => ({ ...state, stream: "failed", error: (error as ApiError).error }));
    });
    return () => source.close();
  }, [id, detail, open]);

  return live;
}
