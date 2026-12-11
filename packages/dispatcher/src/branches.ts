import type { CardKey } from "@baton/dispatcher-records";
import type { Card } from "./board.ts";

/** A card's own agent branch: `agent/<card-key>`, whatever the board's structure. */
export function branchFor(cardKey: CardKey): string {
  return `agent/${cardKey.toLowerCase()}`;
}

/** A spec's integration branch is the spec's own agent branch: `agent/<spec-key>` (ADR 0009). */
export function integrationBranchOf(spec: Pick<Card, "key">): string {
  return branchFor(spec.key);
}
