import type { ReactNode } from "react";
import { Link } from "wouter";
import { homeHref } from "@/links";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      <header className="mb-6 flex items-baseline gap-3">
        <Link href={homeHref} className="text-lg font-semibold tracking-tight">
          kanban-agents
        </Link>
        <span className="text-sm text-muted-foreground">dispatcher control room</span>
      </header>
      <main>{children}</main>
    </div>
  );
}
