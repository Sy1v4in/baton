import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A card's titlebar: what the card is on the left, in mono; its counts, states or controls on the right. */
export function PanelTitlebar({ children, aside, className }: { children: ReactNode; aside?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface-2 px-4 py-2.5", className)}>
      <div className="flex min-w-0 items-center gap-2.5 font-mono text-xs text-muted-foreground">{children}</div>
      {aside && <div className="ml-auto flex shrink-0 flex-wrap items-center gap-3 font-mono text-[11px] text-dim">{aside}</div>}
    </div>
  );
}

/** A home-page section's heading: its number, its name, and a state or count on the right. */
export function SectionHead({ index, title, aside }: { index: string; title: string; aside?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="flex items-baseline gap-3">
        <span className="eyebrow text-live">{index}</span>
        <h2 className="text-xl font-semibold">{title}</h2>
      </div>
      {aside && <div className="flex items-center gap-2 font-mono text-xs text-dim">{aside}</div>}
    </div>
  );
}
