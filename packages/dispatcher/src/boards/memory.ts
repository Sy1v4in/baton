import type { Board, Card, CardListing, CardQuery } from "../board.ts";

export type BoardComment = { cardId: string; author: string; markdown: string };

/** A board held in memory: the test double for every adapter, and the seed of an internal kanban. */
export class InMemoryBoard implements Board {
  readonly comments: BoardComment[] = [];
  private readonly stateNames: string[];
  private readonly cards = new Map<string, Card>();

  constructor(stateNames: string[], cards: Card[] = []) {
    this.stateNames = [...stateNames];
    for (const card of cards) this.add(card);
  }

  add(card: Card): void {
    this.assertState(card.state);
    this.cards.set(card.id, { ...card, labels: [...card.labels] });
  }

  card(cardId: string): Card {
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`Unknown card ${cardId}`);
    return { ...card, labels: [...card.labels] };
  }

  async states(): Promise<string[]> {
    return [...this.stateNames];
  }

  /** Judges the label gate only: an in-memory card has no ownership markers and names its own repository. */
  async listCards(query: CardQuery): Promise<CardListing> {
    const listing: CardListing = { cards: [], ignored: [] };
    for (const stored of this.cards.values()) {
      const trigger = query.triggerStates.includes(stored.state);
      if (!trigger && !query.claimStates.includes(stored.state)) continue;
      const card = { ...stored, labels: [...stored.labels] };
      if (query.label === undefined || card.labels.includes(query.label)) listing.cards.push(card);
      else if (trigger) listing.ignored.push({ ...card, reason: "no label gate" });
    }
    return listing;
  }

  async moveCard(cardId: string, state: string): Promise<void> {
    this.assertState(state);
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`Unknown card ${cardId}`);
    card.state = state;
  }

  async comment(cardId: string, markdown: string, author: string): Promise<void> {
    if (!this.cards.has(cardId)) throw new Error(`Unknown card ${cardId}`);
    this.comments.push({ cardId, author, markdown });
  }

  private assertState(state: string): void {
    if (!this.stateNames.includes(state)) throw new Error(`Unknown state "${state}"`);
  }
}
