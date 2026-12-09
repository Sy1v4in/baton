import { RecentRuns } from "@/components/RecentRuns";

/** `/`: the control room. Each section is its own component; the board status panels go above the recent runs. */
export function HomePage() {
  return (
    <div className="space-y-6">
      <RecentRuns />
    </div>
  );
}
