import type { ReactNode } from "react";
import type { RunRecord } from "../../../shared/runs.ts";
import { PullRequestLink } from "@/components/ExternalLink";
import { Mono } from "@/components/Mono";
import { CardLink, RunLink } from "@/components/RecordLinks";
import { RunOutcomeBadge } from "@/components/run/RunOutcomeBadge";
import { dateTime, duration } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Runs as rows, in the order given (the server's: newest first). Shared by the home page and the card page. */
export function RunTable({ runs }: { runs: RunRecord[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b border-border">
            <Th>Run</Th>
            <Th>Card</Th>
            <Th>Agent</Th>
            <Th>Run outcome</Th>
            <Th>Started</Th>
            <Th>Duration</Th>
            <Th>Pull request</Th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id} className="border-b border-border last:border-0 hover:bg-muted/50">
              <Td>
                <RunLink id={run.id} />
              </Td>
              <Td>
                <CardLink repository={run.repository} cardKey={run.cardKey}>
                  <Mono className="text-muted-foreground">{run.cardKey}</Mono> {run.cardTitle}
                </CardLink>
              </Td>
              <Td className="text-muted-foreground">
                {run.role} · <Mono>{`${run.model}@${run.harness}`}</Mono>
              </Td>
              <Td>
                <RunOutcomeBadge outcome={run.outcome} />
              </Td>
              <Td className="text-muted-foreground">{dateTime(run.startedAt)}</Td>
              <Td className="tabular-nums">{run.endedAt ? duration(run.startedAt, run.endedAt) : "—"}</Td>
              <Td>{run.pullRequestUrl ? <PullRequestLink url={run.pullRequestUrl} /> : "—"}</Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Th({ children }: { children: ReactNode }) {
  return <th className="px-4 py-2 font-medium whitespace-nowrap">{children}</th>;
}

function Td({ children, className }: { children: ReactNode; className?: string }) {
  return <td className={cn("px-4 py-2 whitespace-nowrap", className)}>{children}</td>;
}
