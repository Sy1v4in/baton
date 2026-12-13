import { BoardPanels } from "@/components/board/BoardPanels";
import { RecentRuns } from "@/components/RecentRuns";

/** `/`: the control room. Each section is its own component: the board status panels, then the recent runs. */
export function HomePage() {
  return (
    <div className="space-y-12">
      <BoardPanels />
      <RecentRuns />
    </div>
  );
}
