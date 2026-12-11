import type { CardKey, Repository } from "@baton/dispatcher-records";
import { describe, expect, it } from "vitest";
import type { Card, CardId, IgnoredCard, Parent } from "../src/board.ts";
import type { Rule } from "../src/rules.ts";
import { type TickCommand, type TickEvent, tickDecider, type TickRules } from "../src/tick.ts";

const builder: Rule = {
  role: "builder",
  trigger: "Ready",
  claim: "In Progress",
  success: "In Review",
  failure: "Blocked",
  promptFile: "builder.md",
  model: "sonnet",
  harness: "claude",
};

function card(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id: id as CardId,
    key: `MEN-${id}` as CardKey,
    repository: "acme/menu" as Repository,
    title: `Card ${id}`,
    description: "",
    state: "Ready",
    delegated: true,
    autopilot: false,
    target: "local",
    blockedBy: [],
    hasSubCards: false,
    ...overrides,
  };
}

/** Spec MEN-9, delegated and under autopilot. */
function spec(overrides: Partial<Card> = {}): Card {
  return card("9", { hasSubCards: true, autopilot: true, ...overrides });
}

/** Spec MEN-9 as its sub-cards report it: delegated and under autopilot, in its backlog state. */
function parent(overrides: Partial<Parent> = {}): Parent {
  return { id: "9" as CardId, key: "MEN-9" as CardKey, state: "Backlog", delegated: true, autopilot: true, ...overrides };
}

function blocker(state: string) {
  return { key: "MEN-8" as CardKey, state };
}

function triage(listed: Card | IgnoredCard, observed: { running?: boolean; freeSlots?: number } = {}): TickCommand {
  return { type: "Triage", card: listed, running: false, freeSlots: 2, ...observed };
}

/** Plays the commands through the tick's decider, as the dispatcher does, and returns the events each one decided. */
function play(commands: TickCommand[], rules: Partial<TickRules> = {}): TickEvent[][] {
  const { initialState, decide, evolve } = tickDecider({
    rules: [builder],
    doneState: "Done",
    backlogState: "Backlog",
    publishes: true,
    supports: () => true,
    ...rules,
  });
  let state = initialState();
  return commands.map((command) => {
    const events = decide(command, state);
    state = events.reduce(evolve, state);
    return events;
  });
}

function decided(command: TickCommand, rules: Partial<TickRules> = {}): TickEvent[] {
  return play([command], rules)[0] ?? [];
}

describe("Triage of a card in a trigger state", () => {
  it("ignores a card while any of its blockers is open, and requests its run once every blocker is done", () => {
    expect(decided(triage(card("1", { blockedBy: [blocker("In Progress"), blocker("Done")] })))).toEqual([
      { type: "CardIgnored", card: expect.objectContaining({ id: "1" }), reason: "open blocker" },
    ]);
    expect(decided(triage(card("1", { blockedBy: [blocker("Done"), blocker("Done")] })))).toMatchObject([{ type: "RunRequested", rule: builder }]);
  });

  it("ignores a card whose harness cannot run on its sandbox target, never requesting its run", () => {
    expect(decided(triage(card("1", { target: "cloud" })), { supports: (_rule, target) => target === "local" })).toMatchObject([
      { type: "CardIgnored", reason: "sandbox target not supported by the rule's harness" },
    ]);
  });

  it("ignores a spec without autopilot, which waits for a human to switch it on", () => {
    expect(decided(triage(spec({ autopilot: false })))).toMatchObject([{ type: "CardIgnored", reason: "spec without autopilot" }]);
  });

  it("ignores a sub-card that has sub-cards of its own as a nested spec", () => {
    expect(decided(triage(card("1", { parent: parent(), hasSubCards: true })))).toMatchObject([{ type: "CardIgnored", reason: "nested spec" }]);
  });

  it("ignores a spec and a sub-card under autopilot when the repository does not publish, but not a standalone card", () => {
    const rules = { publishes: false };
    expect(decided(triage(spec()), rules)).toMatchObject([{ type: "CardIgnored", reason: "publishing disabled" }]);
    expect(decided(triage(card("1", { parent: parent() })), rules)).toMatchObject([{ type: "CardIgnored", reason: "publishing disabled" }]);
    expect(decided(triage(card("2")), rules)).toMatchObject([{ type: "RunRequested" }]);
  });

  it("judges nothing about a running card, even one the board now ignores: it stays a running card", () => {
    const ignored: IgnoredCard = { ...card("1"), reason: "Driver present" };
    expect(decided(triage(ignored, { running: true }))).toEqual([]);
  });

  it("lands a sub-card under autopilot on its spec's integration branch, and claims the spec first", () => {
    expect(decided(triage(card("1", { parent: parent() })))).toMatchObject([
      { type: "RunRequested", landsOn: "agent/men-9", claimSpecFirst: { id: "9" } },
    ]);
  });

  it("leaves a spec already in its claim state where it is when one of its sub-cards is claimed", () => {
    const [requested] = decided(triage(card("1", { parent: parent({ state: "In Progress" }) })));
    expect(requested).toMatchObject({ type: "RunRequested", landsOn: "agent/men-9" });
    expect(requested).toHaveProperty("claimSpecFirst", undefined);
  });

  it("claims a Ready spec once in a tick that also claims one of its sub-cards, whichever comes first", () => {
    const readySpec = spec();
    const subCard = card("1", { parent: parent({ state: "Ready" }) });

    const [specFirst, specClaimed, subCardAfter] = play([triage(readySpec), { type: "ReportSpecClaim", card: readySpec }, triage(subCard)]);
    expect(specFirst).toMatchObject([{ type: "SpecClaimRequested" }]);
    expect(specClaimed).toEqual([{ type: "SpecClaimed", specId: "9" }]);
    expect(subCardAfter?.[0]).toHaveProperty("claimSpecFirst", undefined);

    const [subCardFirst, started, specAfter] = play([
      triage(subCard),
      { type: "ReportStart", card: subCard, baseFetch: { status: "ok" }, specClaimed: "9" as CardId },
      triage(readySpec),
    ]);
    expect(subCardFirst).toMatchObject([{ type: "RunRequested", claimSpecFirst: { id: "9" } }]);
    expect(started?.map((event) => event.type)).toEqual(["BaseFetched", "SpecClaimed", "RunStarted"]);
    expect(specAfter).toEqual([]);
  });
});

describe("Reconciliation of a spec in its claim state", () => {
  const claimed = spec({ state: "In Progress" });

  function subCards(...cards: Card[]): TickCommand {
    return { type: "ReportSubCards", card: claimed, rule: builder, subCards: cards };
  }

  it("reads its sub-cards first", () => {
    expect(decided(triage(claimed))).toEqual([{ type: "SpecReconciliationDue", card: claimed, rule: builder }]);
  });

  it("promotes under autopilot only the delegated sub-cards waiting in the backlog state, with no open blocker and no sub-cards", () => {
    const promotable = card("7", { state: "Backlog" });
    const events = decided(
      subCards(
        card("1", { state: "Blocked" }),
        card("2", { state: "In Review" }),
        card("3", { state: "Done" }),
        card("4", { state: "Backlog", delegated: false }),
        card("5", { state: "Backlog", blockedBy: [blocker("Blocked")] }),
        card("6", { state: "Backlog", hasSubCards: true }),
        promotable,
      ),
    );

    expect(events).toEqual([{ type: "SubCardPromotionRequested", subCard: promotable, trigger: "Ready" }]);
  });

  it("promotes nothing without autopilot, and stays live while any of its sub-cards is not Done", () => {
    const withoutAutopilot: TickCommand = { type: "ReportSubCards", card: { ...claimed, autopilot: false }, rule: builder, subCards: [card("1", { state: "Backlog" })] };
    expect(decided(withoutAutopilot)).toEqual([]);
    expect(decided(subCards(card("1", { state: "Done" }), card("2", { state: "In Review" })))).toEqual([]);
  });

  it("never finishes a spec the board reads no sub-card for", () => {
    expect(decided(subCards())).toEqual([{ type: "SubCardsMissing", card: claimed }]);
  });

  it("weighs what it has left to deliver once every sub-card is Done, and finishes it on a repository that does not publish", () => {
    const done = subCards(card("1", { state: "Done" }), card("2", { state: "Done" }));
    expect(decided(done)).toMatchObject([{ type: "DeliveryCheckRequested" }]);
    expect(decided(done, { publishes: false })).toMatchObject([{ type: "SpecFinishRequested" }]);
  });

  it("moves a spec with nothing left to deliver to Done, whatever its latest run and the free slots", () => {
    const delivered: TickCommand = { type: "ReportDelivery", card: claimed, rule: builder, baseFetch: { status: "ok" }, undelivered: false };
    expect(decided(delivered).map((event) => event.type)).toEqual(["BaseFetched", "SpecFinishRequested"]);
  });

  it("weighs its latest run when its integration branch holds undelivered work, and leaves it be when that could not be told", () => {
    const delivery = (undelivered?: boolean): TickCommand => ({ type: "ReportDelivery", card: claimed, rule: builder, baseFetch: { status: "ok" }, undelivered });
    expect(decided(delivery(true)).map((event) => event.type)).toEqual(["BaseFetched", "LatestRunCheckRequested"]);
    expect(decided(delivery()).map((event) => event.type)).toEqual(["BaseFetched"]);
  });

  it("turns a spec whose latest closing run was interrupted into a stale claim, unless this process claimed it since", () => {
    const latest = (claimedHere: boolean): TickCommand => ({
      type: "ReportLatestRun",
      card: claimed,
      rule: builder,
      latestOutcome: "interrupted",
      claimedHere,
      freeSlots: 1,
    });
    expect(decided(latest(false))).toEqual([{ type: "ClaimFoundStale", card: claimed, rule: builder }]);
    expect(decided(latest(true))).toEqual([{ type: "ClosingRequested", card: claimed, rule: builder }]);
  });

  it("starts closing only on a free slot", () => {
    const latest = (freeSlots: number): TickCommand => ({ type: "ReportLatestRun", card: claimed, rule: builder, latestOutcome: "blocked", claimedHere: false, freeSlots });
    expect(decided(latest(0))).toEqual([]);
    expect(decided(latest(1))).toEqual([{ type: "ClosingRequested", card: claimed, rule: builder }]);
  });
});
