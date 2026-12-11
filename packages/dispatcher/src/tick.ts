import type { CardVerdict, IgnoredReason, RunOutcome, WaitingReason } from "@baton/dispatcher-records";
import type { Card, CardId, IgnoredCard, Parent } from "./board.ts";
import { integrationBranchOf } from "./branches.ts";
import type { Rule, SandboxTarget } from "./rules.ts";

/**
 * A pure state machine, in the shape of a Decider: `decide` turns a command into the events it implies, given the
 * state they evolved so far, and `evolve` folds each event into that state. Nothing here touches the board, git or
 * the records: the dispatcher carries the events out and reports what the world answered as the next command.
 */
export type Decider<State, Command, Event> = {
  initialState(): State;
  decide(command: Command, state: State): Event[];
  evolve(state: State, event: Event): State;
};

/** The ignored reasons only the dispatcher can judge: the board knows nothing of them. */
const UNSUPPORTED_TARGET = "sandbox target not supported by the rule's harness" satisfies IgnoredReason;
const OPEN_BLOCKER = "open blocker" satisfies IgnoredReason;
const NESTED_SPEC = "nested spec" satisfies IgnoredReason;
const SPEC_WITHOUT_AUTOPILOT = "spec without autopilot" satisfies IgnoredReason;
const PUBLISHING_DISABLED = "publishing disabled" satisfies IgnoredReason;

/**
 * How this tick's fetch of the base went. It is tried at most once, by the first start or finished spec that needs
 * it, so an idle tick never reaches the remote; once failed, it fails every card that would start after it.
 */
export type BaseFetch = { status: "untried" } | { status: "ok" } | { status: "failed"; error: unknown };

export type TickState = {
  baseFetch: BaseFetch;
  /** The specs this tick moved to their claim state: the listing still shows them where they were. */
  claimedSpecs: ReadonlySet<CardId>;
  /** The verdicts on the cards left in a trigger state, written to the dispatcher status at the end of the tick. */
  waiting: readonly CardVerdict[];
  ignored: readonly CardVerdict[];
};

/** Which step of a start failed: the card stays in its trigger state and waits, and is retried next tick. */
export type StartFailure = { step: "base" | "integration" | "spec claim" | "claim"; error: unknown };

export type TickCommand =
  /** A card of this tick's listing to judge, with what the dispatcher sees of its own agents now. */
  | { type: "Triage"; card: Card | IgnoredCard; running: boolean; freeSlots: number }
  /** How a requested run's start went: the base as fetched, the spec claimed first, and the step that failed. */
  | { type: "ReportStart"; card: Card; baseFetch: BaseFetch; specClaimed?: CardId; failure?: StartFailure }
  | { type: "ReportSpecClaim"; card: Card; failure?: { error: unknown } }
  /** A spec's sub-cards as the board reads them now, in every state, delegated or not. */
  | { type: "ReportSubCards"; card: Card; rule: Rule; subCards: Card[] }
  /**
   * Whether a finished spec's integration branch holds commits the base does not, both fetched this tick; absent
   * when that could not be told (the error is logged), and the spec stays where it is until the next tick.
   */
  | { type: "ReportDelivery"; card: Card; rule: Rule; baseFetch: BaseFetch; undelivered?: boolean }
  /**
   * The outcome of the spec's latest run, with what the dispatcher sees of itself now: whether this process claimed
   * the spec, and its free slots.
   */
  | { type: "ReportLatestRun"; card: Card; rule: Rule; latestOutcome?: RunOutcome; claimedHere: boolean; freeSlots: number };

export type TickEvent =
  | { type: "CardIgnored"; card: Card; reason: IgnoredReason }
  /** `cause`: the error that holds the card back, which the dispatcher logs. */
  | { type: "CardWaited"; card: Card; reason: WaitingReason; cause?: unknown }
  | { type: "ClaimFoundStale"; card: Card; rule: Rule }
  | { type: "SpecReconciliationDue"; card: Card; rule: Rule }
  | { type: "SubCardPromotionRequested"; subCard: Card; trigger: string }
  /** The board said the card has sub-cards, then read none: an empty read must never finish the spec. */
  | { type: "SubCardsMissing"; card: Card }
  | { type: "DeliveryCheckRequested"; card: Card; rule: Rule; baseFetch: BaseFetch }
  | { type: "LatestRunCheckRequested"; card: Card; rule: Rule }
  | { type: "SpecFinishRequested"; card: Card; rule: Rule }
  | { type: "ClosingRequested"; card: Card; rule: Rule }
  | { type: "SpecClaimRequested"; card: Card; rule: Rule }
  /**
   * `landsOn`: the integration branch a sub-card under autopilot lands on. `claimSpecFirst`: the delegated spec the
   * claim moves to its claim state first.
   */
  | { type: "RunRequested"; card: Card; rule: Rule; landsOn?: string; claimSpecFirst?: Parent; baseFetch: BaseFetch }
  | { type: "BaseFetched" }
  | { type: "BaseFetchFailed"; error: unknown }
  | { type: "SpecClaimed"; specId: CardId }
  | { type: "RunStarted"; card: Card };

export type TickRules = {
  rules: Rule[];
  doneState: string;
  /** The only state autopilot promotes a spec's sub-cards from. */
  backlogState: string;
  /** Whether the dispatcher publishes and has integration branches: what lets specs and sub-cards land at all. */
  publishes: boolean;
  /** Whether the rule's harness runs on `target`. Asked before the claim: a card it cannot run is never claimed. */
  supports(rule: Rule, target: SandboxTarget): boolean;
};

/** The decisions of one tick, card by card: which cards are ignored, wait, start, or are reconciled as specs. */
export function tickDecider({ rules, doneState, backlogState, publishes, supports }: TickRules): Decider<TickState, TickCommand, TickEvent> {
  const ruleByTrigger = new Map(rules.map((rule) => [rule.trigger, rule]));
  const ruleByClaim = new Map(rules.map((rule) => [rule.claim, rule]));

  function triage({ card, running, freeSlots }: Extract<TickCommand, { type: "Triage" }>, state: TickState): TickEvent[] {
    // A running card the board now ignores is being stopped: it stays a running card until its agent is gone.
    if (running) return [];
    if ("reason" in card) return [ignored(card, card.reason)];
    const claimedBy = ruleByClaim.get(card.state);
    if (claimedBy) {
      if (!card.hasSubCards) return [{ type: "ClaimFoundStale", card, rule: claimedBy }];
      // A spec in its claim state is reconciled every tick, from its sub-cards as the board reads them now. A closing
      // run already alive made it a running card above.
      return [{ type: "SpecReconciliationDue", card, rule: claimedBy }];
    }
    const rule = ruleByTrigger.get(card.state);
    if (!rule) return [];
    // Judged after the board's own conditions: a card in a trigger state whose blocker is not the board's done state
    // is an ignored card, and is claimed on the first tick after its last blocker reaches that state.
    if (hasOpenBlocker(card, doneState)) return [ignored(card, OPEN_BLOCKER)];
    // The structure the board reports, judged here in one place: a sub-card with sub-cards is a nested spec, a spec
    // in a trigger state without autopilot waits for a human to switch it on, and a spec or sub-card whose repository
    // does not publish can never land its work.
    if (card.parent !== undefined && card.hasSubCards) return [ignored(card, NESTED_SPEC)];
    if (card.hasSubCards && !card.autopilot) return [ignored(card, SPEC_WITHOUT_AUTOPILOT)];
    // A sub-card's mode is fixed here, at its claim, by whether its spec carries autopilot now (ADR 0009): under
    // autopilot it lands on its spec's integration branch, otherwise it is published like a standalone card.
    const landsOn = card.parent !== undefined && underAutopilot(card.parent) ? integrationBranchOf(card.parent) : undefined;
    if ((card.hasSubCards || landsOn !== undefined) && !publishes) return [ignored(card, PUBLISHING_DISABLED)];
    // A spec with autopilot is claimed into its claim state: no ownership markers, no builder, a comment.
    if (card.hasSubCards) return state.claimedSpecs.has(card.id) ? [] : [{ type: "SpecClaimRequested", card, rule }];
    // Checked before the claim: a run that cannot start must leave the card where the human can fix it.
    if (!supports(rule, card.target)) return [ignored(card, UNSUPPORTED_TARGET)];
    if (freeSlots <= 0) return [waited(card, "no free slot")];
    // A failed fetch leaves the card in its trigger state: no agent ever starts on stale code.
    if (state.baseFetch.status === "failed") return [waited(card, BASE_FETCH_FAILING, state.baseFetch.error)];
    // A sub-card's spec, when delegated, is claimed first, so a failure leaves the sub-card waiting; a spec that is
    // not delegated is invisible to the dispatcher and left where it is (ADR 0009).
    const spec = card.parent;
    const claimSpecFirst = spec?.delegated && spec.state !== rule.claim && !state.claimedSpecs.has(spec.id) ? spec : undefined;
    return [{ type: "RunRequested", card, rule, landsOn, claimSpecFirst, baseFetch: state.baseFetch }];
  }

  function decide(command: TickCommand, state: TickState): TickEvent[] {
    switch (command.type) {
      case "Triage":
        return triage(command, state);
      case "ReportStart": {
        const { card, failure, specClaimed } = command;
        return [
          ...fetched(state, command.baseFetch),
          ...(specClaimed !== undefined ? [{ type: "SpecClaimed", specId: specClaimed } as const] : []),
          failure ? waited(card, whyWaiting(failure), failure.error) : { type: "RunStarted", card },
        ];
      }
      case "ReportSpecClaim": {
        const { card, failure } = command;
        return failure ? [waited(card, claimFailed(failure.error), failure.error)] : [{ type: "SpecClaimed", specId: card.id }];
      }
      case "ReportSubCards":
        return reconcile(command, state);
      case "ReportDelivery": {
        const { card, rule, undelivered } = command;
        const fetches = fetched(state, command.baseFetch);
        if (undelivered === undefined) return fetches;
        // With nothing to deliver, every slice reached the base through its own pull request.
        return [...fetches, { type: undelivered ? "LatestRunCheckRequested" : "SpecFinishRequested", card, rule }];
      }
      case "ReportLatestRun": {
        const { card, rule, latestOutcome, claimedHere, freeSlots } = command;
        // A restart never resumes closing on its own, so a spec whose latest closing run was interrupted is a stale
        // claim, moved to Blocked (ADR 0002). Once this process has claimed the spec again, that interrupted run
        // predates the human's move and closing restarts.
        if (latestOutcome === "interrupted" && !claimedHere) return [{ type: "ClaimFoundStale", card, rule }];
        if (freeSlots <= 0) return []; // closing waits for a slot like any run
        return [{ type: "ClosingRequested", card, rule }];
      }
    }
  }

  /**
   * Reconciles a spec in its claim state. While it carries autopilot its frontier is promoted, and removing the label
   * only stops the promotion: running sub-cards finish. While any sub-card is not done the spec stays live, never a
   * stale claim. Once every sub-card is done, what the spec still has to deliver decides how it ends, not its mode,
   * which may have changed along the way: a repository that does not publish has nothing to deliver, and the spec
   * moves to the done state.
   */
  function reconcile({ card, rule, subCards }: Extract<TickCommand, { type: "ReportSubCards" }>, state: TickState): TickEvent[] {
    if (subCards.length === 0) return [{ type: "SubCardsMissing", card }];
    if (subCards.some((sub) => sub.state !== doneState)) {
      if (!card.autopilot) return [];
      return frontierOf(subCards).map((subCard) => ({ type: "SubCardPromotionRequested", subCard, trigger: rule.trigger }));
    }
    if (!publishes) return [{ type: "SpecFinishRequested", card, rule }];
    return [{ type: "DeliveryCheckRequested", card, rule, baseFetch: state.baseFetch }];
  }

  /**
   * Autopilot chains a spec: every delegated sub-card that waits in the backlog state, has no open blocker and is not
   * a nested spec is moved to the spec rule's trigger state, where the usual path picks it up on a later tick, within
   * the slots. Any other sub-card is never touched: a `Blocked`, `In review` or `Done` one is never re-run, one that is
   * not delegated is left to humans.
   */
  function frontierOf(subCards: Card[]): Card[] {
    return subCards.filter((sub) => sub.state === backlogState && sub.delegated && !hasOpenBlocker(sub, doneState) && !sub.hasSubCards);
  }

  return { initialState, decide, evolve };
}

function initialState(): TickState {
  return { baseFetch: { status: "untried" }, claimedSpecs: new Set(), waiting: [], ignored: [] };
}

function evolve(state: TickState, event: TickEvent): TickState {
  switch (event.type) {
    case "CardIgnored":
      return { ...state, ignored: [...state.ignored, verdictOn(event.card, "ignored", { reason: event.reason })] };
    case "CardWaited":
      return { ...state, waiting: [...state.waiting, verdictOn(event.card, "waiting", { reason: event.reason })] };
    case "BaseFetched":
      return { ...state, baseFetch: { status: "ok" } };
    case "BaseFetchFailed":
      return { ...state, baseFetch: { status: "failed", error: event.error } };
    case "SpecClaimed":
      return { ...state, claimedSpecs: new Set([...state.claimedSpecs, event.specId]) };
    default:
      return state;
  }
}

const BASE_FETCH_FAILING = "base fetch failing" satisfies WaitingReason;

/** The base fetch a report brings, when this tick had not fetched the base yet. */
function fetched(state: TickState, reported: BaseFetch): TickEvent[] {
  if (state.baseFetch.status !== "untried") return [];
  switch (reported.status) {
    case "ok":
      return [{ type: "BaseFetched" }];
    case "failed":
      return [{ type: "BaseFetchFailed", error: reported.error }];
    case "untried":
      return [];
  }
}

/** The integration branch is a sub-card's fetched base (ADR 0009): it waits as any card on a failing fetch. */
function whyWaiting({ step, error }: StartFailure): WaitingReason {
  return step === "base" || step === "integration" ? BASE_FETCH_FAILING : claimFailed(error);
}

/** Still in its trigger state, and retried next tick: it waits, for a board that accepts the claim. */
function claimFailed(error: unknown): WaitingReason {
  return `claim failed: ${firstLine(describe(error))}`;
}

function ignored(card: Card, reason: IgnoredReason): TickEvent {
  return { type: "CardIgnored", card, reason };
}

function waited(card: Card, reason: WaitingReason, cause?: unknown): TickEvent {
  return { type: "CardWaited", card, reason, cause };
}

/** A blocker is open until it reaches the board's done state; a card with one never starts. */
function hasOpenBlocker(card: Card, doneState: string): boolean {
  return card.blockedBy.some((blocker) => blocker.state !== doneState);
}

/** A sub-card is under autopilot when its spec is delegated and chains its sub-cards (ADR 0009). */
function underAutopilot(spec: Parent): boolean {
  return spec.delegated && spec.autopilot;
}

export function verdictOn(card: Card, verdict: CardVerdict["verdict"], details: Pick<CardVerdict, "reason" | "runId">): CardVerdict {
  // A detail left undefined is left out of the status, which is written as JSON.
  return { repository: card.repository, cardKey: card.key, title: card.title, verdict, ...details };
}

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/** A verdict's reason is one line on a panel: an error's first line says what went wrong. */
function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}
