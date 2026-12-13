import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The palette's meanings (see index.css): each tone is one hue, on a tint of itself. */
const PILL_TONE = {
  live: "bg-live/14 text-live",
  attention: "bg-attention/16 text-attention",
  ok: "bg-ok/16 text-ok",
  warn: "bg-warn/16 text-warn",
  danger: "bg-danger/16 text-danger",
  dispatcher: "bg-dispatcher/16 text-dispatcher",
  dim: "bg-dim/20 text-muted-foreground",
} as const;

export type Tone = keyof typeof PILL_TONE;

/** A short state or count, in mono capitals: an outcome, a number of cards. */
export function Pill({ tone, title, className, children }: { tone: Tone; title?: string; className?: string; children: ReactNode }) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-5 w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 font-mono text-[10px] leading-none tracking-[0.08em] whitespace-nowrap uppercase tabular-nums",
        PILL_TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
