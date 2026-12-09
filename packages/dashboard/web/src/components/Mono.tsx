import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Ids, keys, branches, commits: anything copied verbatim. */
export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cn("font-mono text-[0.85em]", className)}>{children}</code>;
}
