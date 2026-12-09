import { useEffect, useState } from "react";
import type { BoardsResponse } from "../../../shared/boards.ts";

export const boardsEventsPath = "/api/boards/events";

export type BoardsState =
  | { status: "connecting" }
  | { status: "unreachable" }
  /** `live` is false while the stream is down: the boards shown are the last ones received. */
  | { status: "ok"; data: BoardsResponse; live: boolean };

/**
 * Every board's status, live: the stream sends every board at once, then again on every change (a new tick, a board
 * turning stale). `EventSource` reconnects by itself; meanwhile the last boards stay on screen.
 */
export function useBoards(): BoardsState {
  const [state, setState] = useState<BoardsState>({ status: "connecting" });
  useEffect(() => {
    const source = new EventSource(boardsEventsPath);
    source.onmessage = (message: MessageEvent<string>) => {
      setState({ status: "ok", data: JSON.parse(message.data) as BoardsResponse, live: true });
    };
    source.onerror = () => {
      setState((current) => (current.status === "ok" ? { ...current, live: false } : { status: "unreachable" }));
    };
    return () => source.close();
  }, []);
  return state;
}
