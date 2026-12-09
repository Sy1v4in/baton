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
  states: string[];
  /** When set, only cards carrying this label are returned. */
  label?: string;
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
  listCards(query: CardQuery): Promise<Card[]>;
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
