import { useBoards } from "@/api/boards";
import { SectionHead } from "@/components/Panel";
import { Pill } from "@/components/Pill";
import { Card } from "@/components/ui/card";
import { useNow } from "@/lib/use-now";
import { BoardPanel } from "./BoardPanel";

/** The home page's board status panels, one per board, updated live from the status stream. */
export function BoardPanels() {
  const state = useBoards();
  const now = useNow();
  return (
    <section>
      <SectionHead index="01" title="Boards" aside={<StreamPill state={state} />} />
      <BoardPanelsBody state={state} now={now} />
    </section>
  );
}

type BoardsState = ReturnType<typeof useBoards>;

function StreamPill({ state }: { state: BoardsState }) {
  if (state.status === "connecting") return <Pill tone="dim">connecting</Pill>;
  if (state.status === "unreachable") return <Pill tone="danger">unreachable</Pill>;
  if (!state.live) return <Pill tone="attention">reconnecting</Pill>;
  return (
    <Pill tone="live">
      <span className="size-1.5 animate-pulse rounded-full bg-live" />
      live
    </Pill>
  );
}

function BoardPanelsBody({ state, now }: { state: BoardsState; now: number }) {
  if (state.status === "connecting") return <Note>Connecting to the dispatcher statuses…</Note>;
  if (state.status === "unreachable") return <Note tone="error">Could not reach the dispatcher statuses; retrying.</Note>;
  const { boards } = state.data;
  return (
    <div className="space-y-3">
      {!state.live && <p className="text-xs text-attention">Reconnecting: the panels show the last statuses received.</p>}
      {boards.length === 0 ? (
        <Note>No dispatcher has written a status yet: start one with `npm start`.</Note>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {boards.map((board) => (
            <BoardPanel key={board.boardId} board={board} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

function Note({ children, tone = "muted" }: { children: string; tone?: "muted" | "error" }) {
  return (
    <Card className="py-0">
      <p className={tone === "error" ? "px-4 py-6 text-sm text-danger" : "px-4 py-6 text-sm text-muted-foreground"}>{children}</p>
    </Card>
  );
}
