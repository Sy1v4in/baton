import { ChevronRight, CircleAlert, Server } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { BoardStatus, CardVerdict, IgnoredGroup } from "../../../../shared/boards.ts";
import { Mono } from "@/components/Mono";
import { PanelTitlebar } from "@/components/Panel";
import { Pill } from "@/components/Pill";
import { CardLink, RunLink } from "@/components/RecordLinks";
import { Dot, Orbit } from "@/components/Signal";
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
    <Card className={cn("gap-0 py-0", stale && "border-danger/60")}>
      <PanelTitlebar
        aside={
          <span className={cn(stale && "text-danger")}>
            {stale ? "stopped or stuck · " : ""}last tick {ago(board.lastTickAt, now)}
          </span>
        }
      >
        <Dot tone={stale ? "danger" : "ok"} halo />
        <span className="truncate text-foreground">{board.boardId}</span>
      </PanelTitlebar>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3">
        <div className="min-w-0 text-xs">
          <div className="truncate font-mono text-muted-foreground">{board.repositories.join(" · ")}</div>
          <div className="mt-1 flex items-center gap-1.5 text-dim">
            <Server className="size-3 shrink-0" aria-hidden />
            <Mono>{board.host}</Mono> · pid <Mono>{board.pid}</Mono>
          </div>
        </div>
        <Slots used={board.slots.used} max={board.slots.max} />
      </div>
      {(board.lastPollFailure || board.baseFetch === "failed") && (
        <div className="flex flex-col gap-1 border-t border-danger/30 bg-danger/8 px-4 py-2 text-xs text-danger">
          {board.lastPollFailure && (
            <Alert>
              poll failed ×{board.lastPollFailure.count}: {board.lastPollFailure.message} ({ago(board.lastPollFailure.at, now)})
            </Alert>
          )}
          {board.baseFetch === "failed" && <Alert>base fetch failing: no agent starts</Alert>}
        </div>
      )}
      <div className="grid flex-1 gap-px border-t border-border bg-border sm:grid-cols-3">
        <VerdictColumn title="Running" cards={board.running} marker={<Orbit className="mt-0.5" />} />
        <VerdictColumn title="Waiting" cards={board.waiting} marker={<Dot tone="attention" className="mt-1.5" />} />
        <IgnoredColumn groups={board.ignored} />
      </div>
    </Card>
  );
}

function Slots({ used, max }: { used: number; max: number }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="eyebrow">slots</span>
      <div className="flex gap-1" aria-hidden>
        {Array.from({ length: max }, (_, index) => (
          <span
            key={index}
            className={cn(
              "h-2.5 w-4 rounded-[3px]",
              index < used ? "bg-live shadow-[0_0_10px_-2px] shadow-live/70" : "bg-surface-2 ring-1 ring-border ring-inset",
            )}
          />
        ))}
      </div>
      <span className="font-mono text-xs tabular-nums">
        {used}
        <span className="text-dim">/{max}</span>
      </span>
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-start gap-1.5">
      <CircleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span>{children}</span>
    </span>
  );
}

function ColumnTitle({ title, count }: { title: string; count: number }) {
  return (
    <h3 className="eyebrow mb-3 flex items-center gap-2">
      {title}
      <span className="text-muted-foreground tabular-nums">{count}</span>
    </h3>
  );
}

function CardLabel({ card }: { card: CardVerdict }) {
  return (
    <>
      <Mono className="text-dim">
        {card.repository.split("/")[1]}#{card.cardKey}
      </Mono>{" "}
      {card.title}
    </>
  );
}

function None() {
  return <p className="font-mono text-xs text-dim">none</p>;
}

/** Ignored cards are mostly the team's regular work: one folded group per reason, so they never drown the rest. */
function IgnoredColumn({ groups }: { groups: IgnoredGroup[] }) {
  const count = groups.reduce((total, group) => total + group.count, 0);
  return (
    <div className="bg-card p-4">
      <ColumnTitle title="Ignored" count={count} />
      <div className="space-y-0.5">
        {groups.map((group) => (
          <IgnoredReasonGroup key={group.reason} group={group} />
        ))}
        {groups.length === 0 && <None />}
      </div>
    </div>
  );
}

function IgnoredReasonGroup({ group }: { group: IgnoredGroup }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-1.5 rounded-md px-2 py-1 text-left text-sm text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
        onClick={() => setOpen(!open)}
      >
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} aria-hidden />
        <span className="flex-1">{group.reason}</span>
        <Pill tone="dim">{group.count}</Pill>
      </button>
      {open && (
        <ul className="mt-1 mb-2 ml-1.5 space-y-1 border-l border-border pl-3.5">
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
function VerdictColumn({ title, cards, marker }: { title: string; cards: CardVerdict[]; marker: ReactNode }) {
  return (
    <div className="bg-card p-4">
      <ColumnTitle title={title} count={cards.length} />
      <ul className="space-y-2.5">
        {cards.map((card) => {
          const label = <CardLabel card={card} />;
          return (
            <li key={`${card.repository}/${card.cardKey}`} className="flex gap-2.5 text-sm">
              {marker}
              <div className="min-w-0">
                {card.runId ? (
                  <RunLink id={card.runId}>{label}</RunLink>
                ) : (
                  <CardLink repository={card.repository} cardKey={card.cardKey}>
                    {label}
                  </CardLink>
                )}
                {card.reason && <div className="mt-0.5 text-xs text-attention">{card.reason}</div>}
              </div>
            </li>
          );
        })}
      </ul>
      {cards.length === 0 && <None />}
    </div>
  );
}
