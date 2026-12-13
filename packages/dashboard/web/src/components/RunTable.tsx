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
        <thead className="eyebrow bg-surface-2 text-left text-[10.5px]">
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
            <tr key={run.id} className="border-b border-border/60 transition-colors last:border-0 hover:bg-surface-2/60">
              <Td>
                <RunLink id={run.id} />
              </Td>
              <Td>
                <CardLink repository={run.repository} cardKey={run.cardKey}>
                  <Mono className="text-dim">{run.cardKey}</Mono> {run.cardTitle}
                </CardLink>
              </Td>
              <Td className="text-muted-foreground">
                {run.role} <span className="text-dim">·</span> <Mono className="text-dim">{`${run.model}@${run.harness}`}</Mono>
              </Td>
              <Td>
                <RunOutcomeBadge outcome={run.outcome} />
              </Td>
              <Td className="text-muted-foreground">{dateTime(run.startedAt)}</Td>
              <Td className="font-mono text-xs tabular-nums">{run.endedAt ? duration(run.startedAt, run.endedAt) : <Empty />}</Td>
              <Td>{run.pullRequestUrl ? <PullRequestLink url={run.pullRequestUrl} /> : <Empty />}</Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Empty() {
  return <span className="text-dim">—</span>;
}

function Th({ children }: { children: ReactNode }) {
  return <th className="px-4 py-2.5 font-normal whitespace-nowrap">{children}</th>;
}

function Td({ children, className }: { children: ReactNode; className?: string }) {
  return <td className={cn("px-4 py-3 whitespace-nowrap", className)}>{children}</td>;
}
