import type { CardKey, IgnoredReason as VerdictIgnoredReason, Repository } from "@baton/dispatcher-records";
import type { SandboxTarget } from "./rules.ts";

/** A card as its board's adapter identifies it: an opaque id (a GitHub issue id, a Linear issue id), never read here. */
export type CardId = string & { readonly __brand: "CardId" };

/** A card that must be `Done` before this card can start, as its board reports it. */
export type Blocker = { key: CardKey; state: string };

/**
 * A card's parent spec, as the board reports it: the spec's id, key and current state, and what it needs, so that a
 * sub-card's mode is read at its claim without another read of the board.
 */
export type Parent = {
  id: CardId;
  key: CardKey;
  state: string;
  /** The team handed the spec to agents. */
  delegated: boolean;
  /** The spec chains its sub-cards. */
  autopilot: boolean;
};

/**
 * A card says what it needs, never its labels: a label is only how a board expresses a need, and the board's adapter
 * is the only code that reads labels.
 */
export type Card = {
  id: CardId;
  /** Human-readable key shown on the board, e.g. "MEN-123" or "12". Used to name branches. */
  key: CardKey;
  /** The repository the card's work lands in, as `owner/repo`; the key is unique only within it. */
  repository: Repository;
  title: string;
  description: string;
  state: string;
  /** The team handed the card to agents (the delegation label): the dispatcher touches only delegated cards. */
  delegated: boolean;
  /** The spec chains its sub-cards (the autopilot label). */
  autopilot: boolean;
  /** The sandbox the card runs in (the cloud label). */
  target: SandboxTarget;
  url?: string;
  /** The cards, with their current state, that must be `Done` before this one can start. */
  blockedBy: Blocker[];
  /** The spec this card belongs to, when it is a sub-card. A spec is recognized by its structure, never by a label. */
  parent?: Parent;
  /** Whether the card has sub-cards of its own: then it is a spec, whatever its needs. */
  hasSubCards: boolean;
};

export type CardQuery = {
  /** States the dispatcher dispatches from: every card in them is returned, dispatchable or ignored. */
  triggerStates: string[];
  /** States the dispatcher's agents work in: only delegated cards of the board's repository are returned. */
  claimStates: string[];
  /**
   * The ids of the cards the dispatcher's agents work on, and of the specs of those that are sub-cards: the listing
   * says where each one went once it no longer qualifies.
   */
  running?: CardId[];
};

/**
 * The conditions of the dispatch predicate a board can judge. When several fail, the first one in this order is
 * named: delegation, then the repository, then the ownership markers, the dispatcher's `Driver` before the assignee.
 * The dispatcher's own reasons -- the sandbox target, the open blockers and the spec structure -- are judged after it,
 * never here.
 */
export type IgnoredReason = Exclude<
  VerdictIgnoredReason,
  | "sandbox target not supported by the rule's harness"
  | "open blocker"
  | "nested spec"
  | "spec without autopilot"
  | "publishing disabled"
>;

/** A trigger-state card the dispatcher must not take, and the condition it misses. */
export type IgnoredCard = Card & { reason: IgnoredReason };

/** One poll of the board: the cards the dispatcher acts on, and the trigger-state cards it must leave alone. */
export type CardListing = {
  cards: Card[];
  ignored: IgnoredCard[];
  /**
   * The running cards (`CardQuery.running`) found neither in `cards` nor in `ignored`, as they are now: moved to a
   * state the dispatcher does not watch, or no longer delegated in their claim state. A card the board no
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
  moveCard(cardId: CardId, state: string): Promise<void>;
  /** `author` is the agent role; adapters without agent identities render it in the body. */
  comment(cardId: CardId, markdown: string, author: string): Promise<void>;
  /**
   * Board-specific step run when the dispatcher claims a card, right after moving it to the claim
   * state. On GitHub this assigns the token owner and writes the Driver field with the agent's model.
   * Boards without ownership markers omit it and the dispatcher skips it.
   */
  claim?(cardId: CardId, driver: string): Promise<void>;
  /**
   * Counterpart of `claim`, run when a run closes whatever its outcome: clears the ownership markers the claim wrote,
   * so they only mean that a run holds the card now. On GitHub it empties the Driver and removes the token owner from
   * the assignees, leaving any other assignee. Boards without ownership markers omit it.
   */
  release?(cardId: CardId): Promise<void>;
  /**
   * Records on the card the Attribution of a role's work: the driver (`model@harness`) whose run ended `done`,
   * replacing the role's previous one. Each adapter chooses its form; it never takes part in the dispatch predicate.
   */
  attribute?(cardId: CardId, role: string, driver: string): Promise<void>;
  /** A spec's sub-cards, in every state, delegated or not. */
  subCards(cardId: CardId): Promise<Card[]>;
}
