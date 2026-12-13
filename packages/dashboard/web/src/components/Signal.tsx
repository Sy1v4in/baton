import { cn } from "@/lib/utils";

const DOT_TONE = {
  live: "bg-live ring-live/20",
  attention: "bg-attention ring-attention/20",
  ok: "bg-ok ring-ok/20",
  danger: "bg-danger ring-danger/25",
  dim: "bg-dim ring-dim/20",
} as const;

/** A still state: a board alive or stale, a card waiting. `halo` rings it, for the one state a panel is about. */
export function Dot({ tone, halo = false, className }: { tone: keyof typeof DOT_TONE; halo?: boolean; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", DOT_TONE[tone], halo && "ring-3", className)} />;
}

/** Something in motion: an agent at work. */
export function Orbit({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-3 shrink-0 animate-orbit rounded-full border-2 border-live border-t-transparent", className)}
    />
  );
}
