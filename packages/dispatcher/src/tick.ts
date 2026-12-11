import type { CardVerdict, IgnoredReason, WaitingReason } from "@baton/dispatcher-records";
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
  /** A spec's reconciliation is over; it may have fetched the base to weigh what is left to deliver. */
  | { type: "ReportSpecReconciled"; card: Card; baseFetch: BaseFetch };

export type TickEvent =
  | { type: "CardIgnored"; card: Card; reason: IgnoredReason }
  /** `cause`: the error that holds the card back, which the dispatcher logs. */
  | { type: "CardWaited"; card: Card; reason: WaitingReason; cause?: unknown }
  | { type: "ClaimFoundStale"; card: Card; rule: Rule }
  | { type: "SpecReconciliationDue"; card: Card; rule: Rule; baseFetch: BaseFetch }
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
  /** Whether the dispatcher publishes and has integration branches: what lets specs and sub-cards land at all. */
  publishes: boolean;
  /** Whether the rule's harness runs on `target`. Asked before the claim: a card it cannot run is never claimed. */
  supports(rule: Rule, target: SandboxTarget): boolean;
};

/** The decisions of one tick, card by card: which cards are ignored, wait, start, or are reconciled as specs. */
export function tickDecider({ rules, doneState, publishes, supports }: TickRules): Decider<TickState, TickCommand, TickEvent> {
  const ruleByTrigger = new Map(rules.map((rule) => [rule.trigger, rule]));
  const ruleByClaim = new Map(rules.map((rule) => [rule.claim, rule]));

  function triage({ card, running, freeSlots }: Extract<TickCommand, { type: "Triage" }>, state: TickState): TickEvent[] {
    // A running card the board now ignores is being stopped: it stays a running card until its agent is gone.
    if (running) return [];
    if ("reason" in card) return [ignored(card, card.reason)];
    const claimedBy = ruleByClaim.get(card.state);
    if (claimedBy) {
      if (!card.hasSubCards) return [{ type: "ClaimFoundStale", card, rule: claimedBy }];
      // A spec in its claim state is reconciled every tick: with autopilot its frontier is promoted, it stays live
      // while any sub-card is not done, and once every sub-card is done and no closing run is alive, it moves to Done
      // when nothing is left to deliver, or closing starts. Unless, with work to deliver, the spec's latest closing
      // run was interrupted: then it is a stale claim, moved to Blocked.
      return [{ type: "SpecReconciliationDue", card, rule: claimedBy, baseFetch: state.baseFetch }];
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
      case "ReportSpecReconciled":
        return fetched(state, command.baseFetch);
    }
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
export function hasOpenBlocker(card: Card, doneState: string): boolean {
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
