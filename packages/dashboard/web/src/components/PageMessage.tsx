import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A page-level state that is not content: loading, not found, an API error. */
export function PageMessage({ title, children, tone = "muted" }: { title: string; children?: ReactNode; tone?: "muted" | "error" }) {
  return (
    <div className="py-16 text-center">
      <h1 className={cn("text-lg font-semibold", tone === "error" && "text-destructive")}>{title}</h1>
      {children && <div className="mt-2 text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}
