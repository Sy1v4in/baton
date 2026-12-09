import { useBoards } from "@/api/boards";
import { Card } from "@/components/ui/card";
import { useNow } from "@/lib/use-now";
import { BoardPanel } from "./BoardPanel";

/** The home page's board status panels, one per board, updated live from the status stream. */
export function BoardPanels() {
  const state = useBoards();
  const now = useNow();
  if (state.status === "connecting") return <Note>Connecting to the dispatcher statuses…</Note>;
  if (state.status === "unreachable") return <Note tone="error">Could not reach the dispatcher statuses; retrying.</Note>;
  const { boards } = state.data;
  return (
    <section className="space-y-2">
      {!state.live && <p className="text-xs text-amber-700 dark:text-amber-400">Reconnecting: the panels show the last statuses received.</p>}
      {boards.length === 0 ? (
        <Note>No dispatcher has written a status yet: start one with `npm start`.</Note>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {boards.map((board) => (
            <BoardPanel key={board.boardId} board={board} now={now} />
          ))}
        </div>
      )}
    </section>
  );
}

function Note({ children, tone = "muted" }: { children: string; tone?: "muted" | "error" }) {
  return (
    <Card className="py-0">
      <p className={tone === "error" ? "px-4 py-6 text-sm text-destructive" : "px-4 py-6 text-sm text-muted-foreground"}>{children}</p>
    </Card>
  );
}
