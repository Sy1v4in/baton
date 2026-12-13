import type { ReactNode } from "react";
import { Link } from "wouter";
import { Mono } from "@/components/Mono";
import { cardHref, runHref } from "@/links";

/** Links to the dashboard's own pages: no reload. Use them wherever a run or a card is named (tables, verdicts, headers). */

/** The run's page; shows the run id unless told otherwise. */
export function RunLink({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <Link className="transition-colors hover:text-live" href={runHref(id)}>
      {children ?? <Mono>{id}</Mono>}
    </Link>
  );
}

/** The card's page (its runs); shows the card key unless told otherwise. */
export function CardLink({ repository, cardKey, children }: { repository: string; cardKey: string; children?: ReactNode }) {
  return (
    <Link className="transition-colors hover:text-live" href={cardHref(repository, cardKey)}>
      {children ?? <Mono>{cardKey}</Mono>}
    </Link>
  );
}
