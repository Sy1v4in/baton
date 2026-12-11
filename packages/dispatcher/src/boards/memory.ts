import type { Board, Card, CardId, CardListing, CardQuery, Parent } from "../board.ts";
import { cardNeeds, type NeedLabels, parentNeeds } from "./labels.ts";

export type BoardComment = { cardId: CardId; author: string; markdown: string };

/**
 * A card as the in-memory board holds it: the labels it reads the card's needs from, and the reference to its parent
 * spec, whose needs it reads from the spec's own labels when the spec is on the board.
 */
export type StoredCard = Omit<Card, "delegated" | "autopilot" | "target" | "parent"> & {
  labels: string[];
  parent?: Pick<Parent, "id" | "key" | "state">;
};

/** A board held in memory: the test double for every adapter, and the seed of an internal kanban. */
export class InMemoryBoard implements Board {
  readonly comments: BoardComment[] = [];
  private readonly stateNames: string[];
  private readonly needLabels: NeedLabels;
  private readonly cards = new Map<CardId, StoredCard>();

  constructor(stateNames: string[], needLabels: NeedLabels, cards: StoredCard[] = []) {
    this.stateNames = [...stateNames];
    this.needLabels = needLabels;
    for (const card of cards) this.add(card);
  }

  add(card: StoredCard): void {
    this.assertState(card.state);
    this.cards.set(card.id, copy(card));
  }

  /** The card as the board holds it, labels included. */
  card(cardId: CardId): StoredCard {
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`Unknown card ${cardId}`);
    return copy(card);
  }

  async states(): Promise<string[]> {
    return [...this.stateNames];
  }

  /** Judges the label gate only: an in-memory card has no ownership markers and names its own repository. */
  async listCards(query: CardQuery): Promise<CardListing> {
    const listing: CardListing = { cards: [], ignored: [], departed: [] };
    for (const stored of this.cards.values()) {
      const card = this.toCard(stored);
      const trigger = query.triggerStates.includes(card.state);
      const watched = trigger || query.claimStates.includes(card.state);
      if (watched && card.delegated) listing.cards.push(card);
      else if (trigger) listing.ignored.push({ ...card, reason: "no label gate" });
      else if (query.running?.includes(card.id)) listing.departed.push(card);
    }
    return listing;
  }

  /** A spec's sub-cards: the stored cards that name it as their parent. */
  async subCards(cardId: CardId): Promise<Card[]> {
    return [...this.cards.values()].filter((card) => card.parent?.id === cardId).map((card) => this.toCard(card));
  }

  async moveCard(cardId: CardId, state: string): Promise<void> {
    this.assertState(state);
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`Unknown card ${cardId}`);
    card.state = state;
  }

  async comment(cardId: CardId, markdown: string, author: string): Promise<void> {
    if (!this.cards.has(cardId)) throw new Error(`Unknown card ${cardId}`);
    this.comments.push({ cardId, author, markdown });
  }

  /** What a stored card needs, from its labels; a parent spec missing from the board carries no label. */
  private toCard(stored: StoredCard): Card {
    const { labels, parent, ...card } = stored;
    return {
      ...card,
      ...cardNeeds(labels, this.needLabels),
      parent: parent && { ...parent, ...parentNeeds(this.cards.get(parent.id)?.labels ?? [], this.needLabels) },
    };
  }

  private assertState(state: string): void {
    if (!this.stateNames.includes(state)) throw new Error(`Unknown state "${state}"`);
  }
}

function copy(card: StoredCard): StoredCard {
  return { ...card, labels: [...card.labels] };
}
