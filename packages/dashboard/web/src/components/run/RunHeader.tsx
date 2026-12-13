import type { ReactNode } from "react";
import type { RunRecord } from "../../../../shared/runs.ts";
import { ExternalLink, PullRequestLink } from "@/components/ExternalLink";
import { Mono } from "@/components/Mono";
import { CardLink } from "@/components/RecordLinks";
import { Card } from "@/components/ui/card";
import { dateTime, duration } from "@/lib/format";
import { RunOutcomeBadge } from "./RunOutcomeBadge";

/** The run's header grid (prototype variant A): who ran what, where, when, and what came out of it. */
export function RunHeader({ run, presumedInterrupted = false }: { run: RunRecord; presumedInterrupted?: boolean }) {
  return (
    <div className="space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="eyebrow text-live">run</span>
          <Mono className="text-dim">{run.id}</Mono>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl leading-tight font-semibold sm:text-3xl">{run.cardTitle}</h1>
          <RunOutcomeBadge outcome={run.outcome} presumedInterrupted={presumedInterrupted} />
        </div>
      </div>
      <Card className="gap-0 py-0">
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 p-4 sm:grid-cols-4">
          <Field label="Card">
            <CardLink repository={run.repository} cardKey={run.cardKey} />
            {run.cardUrl && (
              <>
                <span className="text-dim">{" · "}</span>
                <ExternalLink href={run.cardUrl}>open on board</ExternalLink>
              </>
            )}
          </Field>
          <Field label="Repository">
            <Mono>{run.repository}</Mono>
          </Field>
          <Field label="Role">{run.role}</Field>
          <Field label="Harness">{run.harness}</Field>
          <Field label="Model">
            <Mono>{run.model}</Mono>
          </Field>
          <Field label="Sandbox target">{run.target}</Field>
          <Field label="Started">{dateTime(run.startedAt)}</Field>
          <Field label="Ended">{run.endedAt ? dateTime(run.endedAt) : <Empty />}</Field>
          <Field label="Duration">
            {run.endedAt ? <Mono>{duration(run.startedAt, run.endedAt)}</Mono> : <Empty />}
          </Field>
          <Field label="Run outcome">
            <RunOutcomeBadge outcome={run.outcome} presumedInterrupted={presumedInterrupted} />
          </Field>
          <Field label="Branch">
            <Mono>{run.branch}</Mono>
          </Field>
          <Field label="Commits">
            {run.commits.length > 0 ? <Mono>{run.commits.map((sha) => sha.slice(0, 7)).join(", ")}</Mono> : <Empty>none</Empty>}
          </Field>
          <Field label="Pull request">
            {run.pullRequestUrl ? <PullRequestLink url={run.pullRequestUrl} /> : <Empty />}
          </Field>
        </div>
        <div className="border-t border-border bg-surface-2/40 p-4">
          <Field label="Summary" wide>
            {run.summary ?? <Empty />}
          </Field>
        </div>
      </Card>
    </div>
  );
}

function Empty({ children = "—" }: { children?: string }) {
  return <span className="text-dim">{children}</span>;
}

function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="eyebrow mb-1 text-[10px]">{label}</div>
      <div className={wide ? "leading-relaxed whitespace-pre-wrap" : "truncate"}>{children}</div>
    </div>
  );
}
