import type { ReactNode } from "react";
import { Link } from "wouter";
import { homeHref } from "@/links";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-svh">
      <header className="sticky top-0 z-50 border-b border-border bg-ink/80 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-4 px-4 sm:px-6">
          <Link href={homeHref} className="flex items-center gap-2.5 font-heading text-[17px] font-semibold tracking-[-0.01em]">
            <BatonMark />
            baton
          </Link>
          <span className="hidden border-l border-border pl-4 font-mono text-xs text-dim sm:inline">dispatcher control room</span>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">{children}</main>
    </div>
  );
}

/** A baton crossing its orbit: the dispatcher hands the card to an agent. */
function BatonMark() {
  return (
    <svg viewBox="0 0 20 20" className="size-5" aria-hidden>
      <circle cx="10" cy="10" r="7.5" fill="none" stroke="var(--border-strong)" strokeWidth="1.5" />
      <line x1="5.5" y1="14.5" x2="14.5" y2="5.5" stroke="var(--live)" strokeWidth="2.25" strokeLinecap="round" />
      <circle cx="14.5" cy="5.5" r="2" fill="var(--attention)" />
    </svg>
  );
}
