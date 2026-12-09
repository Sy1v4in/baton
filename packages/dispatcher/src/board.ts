import type { IgnoredReason as VerdictIgnoredReason } from "@kanban-agents/dispatcher-records";

export type Card = {
  id: string;
  /** Human-readable key shown on the board, e.g. "MEN-123" or "12". Used to name branches. */
  key: string;
  /** The repository the card's work lands in, as `owner/repo`; the key is unique only within it. */
  repository: string;
  title: string;
  description: string;
  state: string;
  labels: string[];
  url?: string;
};

export type CardQuery = {
  /** States the dispatcher dispatches from: every card in them is returned, dispatchable or ignored. */
  triggerStates: string[];
  /** States the dispatcher's agents work in: only label-gated cards of the board's repository are returned. */
  claimStates: string[];
  /** The label gate. When set, a card without it is never dispatched. */
  label?: string;
  /** The ids of the cards the dispatcher's agents work on: the listing says where each one went once it no longer qualifies. */
  running?: string[];
};

/**
 * The conditions of the dispatch predicate a board can judge. When several fail, the first one in this order is
 * named: the label gate, then the repository, then the ownership markers, the dispatcher's `Driver` before the assignee.
 */
export type IgnoredReason = Exclude<VerdictIgnoredReason, "sandbox target not supported by the rule's harness">;

/** A trigger-state card the dispatcher must not take, and the condition it misses. */
export type IgnoredCard = Card & { reason: IgnoredReason };

/** One poll of the board: the cards the dispatcher acts on, and the trigger-state cards it must leave alone. */
export type CardListing = {
  cards: Card[];
  ignored: IgnoredCard[];
  /**
   * The running cards (`CardQuery.running`) found neither in `cards` nor in `ignored`, as they are now: moved to a
   * state the dispatcher does not watch, or stripped of the label gate in their claim state. A card the board no
   * longer has (deleted, removed from the project) is not in it.
   */
  departed: Card[];
};

/**
 * The whole contract between the dispatcher and a kanban.
 *
 * It is deliberately read-mostly and event-free: the dispatcher polls and
 * reacts to the current state of each card, so any kanban with a read API can
 * implement it. Webhooks, if an adapter has them, are only a wake-up hint.
 */
export interface Board {
  /** Every state name the board knows, used to validate rules at startup. */
  states(): Promise<string[]>;
  /** Never drops a trigger-state card silently: one that fails the dispatch predicate comes back as ignored. */
  listCards(query: CardQuery): Promise<CardListing>;
  moveCard(cardId: string, state: string): Promise<void>;
  /** `author` is the agent role; adapters without agent identities render it in the body. */
  comment(cardId: string, markdown: string, author: string): Promise<void>;
  /**
   * Board-specific step run when the dispatcher claims a card, right after moving it to the claim
   * state. On GitHub this assigns the token owner and writes the Driver field with the agent's model.
   * Boards without ownership markers omit it and the dispatcher skips it.
   */
  claim?(cardId: string, driver: string): Promise<void>;
}
