import type { Board, Card, CardQuery } from "../board.ts";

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

  async listCards(query: CardQuery): Promise<Card[]> {
    return [...this.cards.values()]
      .filter((card) => query.states.includes(card.state))
      .filter((card) => query.label === undefined || card.labels.includes(query.label))
      .map((card) => ({ ...card, labels: [...card.labels] }));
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
