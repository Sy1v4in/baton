import type { ReactNode } from "react";
import type { RunRecord } from "../../../../shared/runs.ts";
import { ExternalLink, PullRequestLink } from "@/components/ExternalLink";
import { Mono } from "@/components/Mono";
import { CardLink } from "@/components/RecordLinks";
import { Card, CardContent } from "@/components/ui/card";
import { dateTime, duration } from "@/lib/format";
import { RunOutcomeBadge } from "./RunOutcomeBadge";

/** The run's header grid (prototype variant A): who ran what, where, when, and what came out of it. */
export function RunHeader({ run, presumedInterrupted = false }: { run: RunRecord; presumedInterrupted?: boolean }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-xl font-semibold">{run.cardTitle}</h1>
        <RunOutcomeBadge outcome={run.outcome} presumedInterrupted={presumedInterrupted} />
        <Mono className="text-muted-foreground">{run.id}</Mono>
      </div>
      <Card size="sm">
        <CardContent className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
          <Field label="Card">
            <CardLink repository={run.repository} cardKey={run.cardKey} />
            {run.cardUrl && (
              <>
                {" · "}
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
          <Field label="Ended">{run.endedAt ? dateTime(run.endedAt) : "—"}</Field>
          <Field label="Duration">{run.endedAt ? duration(run.startedAt, run.endedAt) : "—"}</Field>
          <Field label="Run outcome">
            <RunOutcomeBadge outcome={run.outcome} presumedInterrupted={presumedInterrupted} />
          </Field>
          <Field label="Branch">
            <Mono>{run.branch}</Mono>
          </Field>
          <Field label="Commits">
            {run.commits.length > 0 ? <Mono>{run.commits.map((sha) => sha.slice(0, 7)).join(", ")}</Mono> : "none"}
          </Field>
          <Field label="Pull request">
            {run.pullRequestUrl ? <PullRequestLink url={run.pullRequestUrl} /> : "—"}
          </Field>
          <Field label="Summary" wide>
            {run.summary ?? "—"}
          </Field>
        </CardContent>
      </Card>
    </div>
  );
}

function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "col-span-2 sm:col-span-4" : "min-w-0"}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={wide ? "whitespace-pre-wrap" : "truncate"}>{children}</div>
    </div>
  );
}
