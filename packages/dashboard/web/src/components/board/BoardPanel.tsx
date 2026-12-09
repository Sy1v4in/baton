import { ChevronDown, ChevronRight, CircleAlert, Server } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { BoardStatus, CardVerdict, IgnoredGroup } from "../../../../shared/boards.ts";
import { Mono } from "@/components/Mono";
import { CardLink, RunLink } from "@/components/RecordLinks";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * One board's panel (prototype variant A): whether its dispatcher is alive, its slots, what keeps cards from moving,
 * and the verdict on each card. Liveness and grouping come from the server; `now` only ages the timestamps.
 */
export function BoardPanel({ board, now }: { board: BoardStatus; now: number }) {
  const stale = board.liveness === "stale";
  return (
    <Card className={cn("gap-0 py-0", stale && "ring-2 ring-red-500/40")}>
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-semibold">
            <span className={cn("size-2.5 shrink-0 rounded-full", stale ? "bg-red-500" : "bg-emerald-500")} />
            <Mono>{board.boardId}</Mono>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {board.repositories.join(" · ")} — <Server className="inline size-3" /> {board.host} pid {board.pid}
          </div>
        </div>
        <div className="text-right text-xs">
          <div className={cn("font-medium", stale && "text-red-600 dark:text-red-400")}>
            {stale ? "stopped or stuck — " : ""}last tick {ago(board.lastTickAt, now)}
          </div>
          <Slots used={board.slots.used} max={board.slots.max} />
        </div>
      </div>
      {(board.lastPollFailure || board.baseFetch === "failed") && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border bg-red-500/5 px-4 py-2 text-xs text-red-700 dark:text-red-400">
          {board.lastPollFailure && (
            <Alert>
              poll failed ×{board.lastPollFailure.count}: {board.lastPollFailure.message} ({ago(board.lastPollFailure.at, now)})
            </Alert>
          )}
          {board.baseFetch === "failed" && <Alert>base fetch failing: no agent starts</Alert>}
        </div>
      )}
      <div className="grid gap-px overflow-hidden rounded-b-xl bg-border sm:grid-cols-3">
        <VerdictColumn title="Running" cards={board.running} />
        <VerdictColumn title="Waiting" cards={board.waiting} />
        <IgnoredColumn groups={board.ignored} />
      </div>
    </Card>
  );
}

function Slots({ used, max }: { used: number; max: number }) {
  return (
    <div className="mt-1 flex items-center justify-end gap-2">
      <span className="text-muted-foreground">slots</span>
      <div className="flex gap-0.5" aria-hidden>
        {Array.from({ length: max }, (_, index) => (
          <span key={index} className={cn("h-3 w-5 rounded-sm", index < used ? "bg-sky-500" : "bg-muted")} />
        ))}
      </div>
      <span className="tabular-nums">
        {used}/{max}
      </span>
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <span>
      <CircleAlert className="mr-1 inline size-3" />
      {children}
    </span>
  );
}

function ColumnTitle({ title, count }: { title: string; count: number }) {
  return (
    <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      {title} <span className="tabular-nums">({count})</span>
    </h3>
  );
}

function CardLabel({ card }: { card: CardVerdict }) {
  return (
    <>
      <Mono className="text-muted-foreground">
        {card.repository.split("/")[1]}#{card.cardKey}
      </Mono>{" "}
      {card.title}
    </>
  );
}

/** Ignored cards are mostly the team's regular work: one folded group per reason, so they never drown the rest. */
function IgnoredColumn({ groups }: { groups: IgnoredGroup[] }) {
  const count = groups.reduce((total, group) => total + group.count, 0);
  return (
    <div className="bg-card p-3">
      <ColumnTitle title="Ignored" count={count} />
      <div className="space-y-1">
        {groups.map((group) => (
          <IgnoredReasonGroup key={group.reason} group={group} />
        ))}
        {groups.length === 0 && <p className="text-xs text-muted-foreground">none</p>}
      </div>
    </div>
  );
}

function IgnoredReasonGroup({ group }: { group: IgnoredGroup }) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-1 text-left text-sm hover:text-foreground"
        onClick={() => setOpen(!open)}
      >
        <Chevron className="size-3.5 shrink-0" />
        <span className="flex-1">{group.reason}</span>
        <Badge variant="secondary" className="tabular-nums">
          {group.count}
        </Badge>
      </button>
      {open && (
        <ul className="mt-1 ml-5 space-y-1">
          {group.cards.map((card) => (
            <li key={`${card.repository}/${card.cardKey}`} className="text-xs">
              <CardLink repository={card.repository} cardKey={card.cardKey}>
                <CardLabel card={card} />
              </CardLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A running card links to its run, any other to its card page; a waiting card says why it waits. */
function VerdictColumn({ title, cards }: { title: string; cards: CardVerdict[] }) {
  return (
    <div className="bg-card p-3">
      <ColumnTitle title={title} count={cards.length} />
      <ul className="space-y-2">
        {cards.map((card) => {
          const label = <CardLabel card={card} />;
          return (
            <li key={`${card.repository}/${card.cardKey}`} className="text-sm">
              {card.runId ? (
                <RunLink id={card.runId}>{label}</RunLink>
              ) : (
                <CardLink repository={card.repository} cardKey={card.cardKey}>
                  {label}
                </CardLink>
              )}
              {card.reason && <div className="text-xs text-amber-700 dark:text-amber-400">{card.reason}</div>}
            </li>
          );
        })}
        {cards.length === 0 && <li className="text-xs text-muted-foreground">none</li>}
      </ul>
    </div>
  );
}
