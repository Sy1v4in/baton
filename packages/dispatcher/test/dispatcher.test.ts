import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { type BoardId, type CardKey, type Repository, RecordsReader, RecordsWriter } from "@baton/dispatcher-records";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Card, CardId, CardListing, CardQuery } from "../src/board.ts";
import type { NeedLabels } from "../src/boards/labels.ts";
import { InMemoryBoard, type StoredCard } from "../src/boards/memory.ts";
import type { BaseRef } from "../src/base.ts";
import {
  type AgentJob,
  type AgentOutcome,
  type AgentRunner,
  type Closing,
  type IntegrationBranches,
  type Landing,
  type Logger,
  type Publisher,
  Dispatcher,
} from "../src/dispatcher.ts";
import type { DispatcherConfig, Rule, SandboxTarget } from "../src/rules.ts";

const STATES = ["Backlog", "Ready", "In Progress", "In Review", "Reviewing", "Blocked", "Done"];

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

const reviewer: Rule = {
  role: "reviewer",
  trigger: "In Review",
  claim: "Reviewing",
  success: "Done",
  failure: "Blocked",
  promptFile: "reviewer.md",
  model: "sonnet",
  harness: "claude",
};

const silent = { info() {}, warn() {}, error() {} };

/** The labels the in-memory board reads its cards' needs from. */
const LABELS: NeedLabels = { delegated: "agent", autopilot: "autopilot", cloud: "agent:cloud" };

function card(id: string, overrides: Partial<StoredCard> = {}): StoredCard {
  return { id: cardId(id), key: `MEN-${id}` as CardKey, title: `Card ${id}`, description: "", state: "Ready", labels: ["agent"], repository: "acme/menu" as Repository, blockedBy: [], hasSubCards: false, ...overrides };
}

/** Test ids are plain strings; branded where a card id is expected. */
function cardId(id: string): CardId {
  return id as CardId;
}

function config(overrides: Partial<DispatcherConfig> = {}): DispatcherConfig {
  return { rules: [builder], maxConcurrent: 2, doneState: "Done", backlogState: "Backlog", ...overrides };
}

function outcome(status: AgentOutcome["status"], summary = "Did the work."): AgentOutcome {
  return { status, summary, branch: "agent/men-1", commits: ["0123456789abcdef"] };
}

/** The base new branches fork from, counting its refreshes or failing them with a set error. */
class FakeBase implements BaseRef {
  readonly ref = "origin/main";
  refreshes = 0;
  failure?: Error;

  async refresh(): Promise<void> {
    if (this.failure) throw this.failure;
    this.refreshes++;
  }
}

/** An agent runner whose runs stay pending until the test finishes or fails them. */
class ControlledRunner implements AgentRunner {
  readonly runs: {
    job: AgentJob;
    signal: AbortSignal;
    /** How many base refreshes had happened when this run started. */
    refreshesBefore: number;
    finish(o: AgentOutcome): void;
    crash(e: Error): void;
  }[] = [];
  /** The sandbox targets every rule's harness runs on. */
  targets: SandboxTarget[] = ["local", "cloud"];
  private readonly base: FakeBase;

  constructor(base: FakeBase) {
    this.base = base;
  }

  supports(_rule: Rule, target: SandboxTarget): boolean {
    return this.targets.includes(target);
  }

  run(job: AgentJob, signal: AbortSignal): Promise<AgentOutcome> {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      this.runs.push({ job, signal, refreshesBefore: this.base.refreshes, finish: resolve, crash: reject });
    });
  }

  runFor(cardId: string) {
    const found = this.runs.find((entry) => entry.job.card.id === cardId);
    if (!found) throw new Error(`No run for card ${cardId}`);
    return found;
  }

  /** Every run started for a card, in order: a closing restart starts a new run on the same card. */
  runsFor(cardId: string) {
    return this.runs.filter((entry) => entry.job.card.id === cardId);
  }
}

/** A publisher recording what it was given, or failing with a set error. */
class FakePublisher implements Publisher {
  readonly calls: { card: Card; outcome: AgentOutcome }[] = [];
  failWith?: Error;

  async publish(card: Card, outcome: AgentOutcome): Promise<{ url: string } | null> {
    if (this.failWith) throw this.failWith;
    this.calls.push({ card, outcome });
    return { url: "https://github.com/Sy1v4in/psst/pull/9" };
  }
}

/** The integration branch seam, recording every call in order and landing as told. */
class FakeIntegration implements IntegrationBranches {
  readonly calls: string[] = [];
  /** What the next landings return, in order; then every landing lands with one commit. */
  landings: (Landing | Error)[] = [];
  /** What the next closing pushes return, in order; then every close pushes. */
  closings: (Closing | Error)[] = [];
  /** Whether the integration branch holds work the base does not; a spec under autopilot integrated some. */
  undeliveredWork = true;
  ensureFailure?: Error;
  resetFailure?: Error;

  async ensure(name: string): Promise<void> {
    if (this.ensureFailure) throw this.ensureFailure;
    this.calls.push(`ensure ${name}`);
  }

  async refresh(name: string): Promise<string> {
    this.calls.push(`refresh ${name}`);
    return `origin/${name}`;
  }

  async reset(name: string): Promise<void> {
    if (this.resetFailure) throw this.resetFailure;
    this.calls.push(`reset ${name}`);
  }

  async land(name: string, branch: string): Promise<Landing> {
    this.calls.push(`land ${branch} on ${name}`);
    const next = this.landings.shift() ?? { status: "landed", commits: ["fedcba9876543210"] };
    if (next instanceof Error) throw next;
    return next;
  }

  async undelivered(name: string): Promise<boolean> {
    this.calls.push(`undelivered ${name}`);
    return this.undeliveredWork;
  }

  async close(name: string): Promise<Closing> {
    this.calls.push(`close ${name}`);
    const next = this.closings.shift() ?? { status: "pushed" };
    if (next instanceof Error) throw next;
    return next;
  }
}

/** A board that records its ownership markers, as the GitHub adapter does. */
class ClaimBoard extends InMemoryBoard {
  readonly claims: { cardId: string; driver: string }[] = [];

  async claim(cardId: string, driver: string): Promise<void> {
    this.claims.push({ cardId, driver });
  }
}

/** Like the GitHub adapter, reports a trigger-state card that kept its claim's `Driver` as ignored. */
class OwnershipBoard extends ClaimBoard {
  override async listCards(query: CardQuery): Promise<CardListing> {
    const { cards, ignored, departed } = await super.listCards(query);
    const driven = (card: Card) => query.triggerStates.includes(card.state) && this.claims.some((claim) => claim.cardId === card.id);
    return {
      cards: cards.filter((card) => !driven(card)),
      ignored: [...ignored, ...cards.filter(driven).map((card) => ({ ...card, reason: "Driver present" as const }))],
      departed,
    };
  }
}

const BOARD_ID = "linear:MEN" as BoardId;
const POLL_INTERVAL_MS = 30_000;
const recordsDirs: string[] = [];
afterEach(() => {
  for (const dir of recordsDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh, empty records directory, removed after the test. */
function recordsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kanban-records-"));
  recordsDirs.push(dir);
  return dir;
}

type SetupOptions<B extends InMemoryBoard> = {
  publisher?: Publisher;
  integration?: IntegrationBranches;
  dashboardUrl?: string;
  /** A board subclass seeded by the test; `cards` is ignored when it is given. */
  board?: B;
  /** The records directory; a fresh temporary one by default. */
  records?: string;
  /** The values the records writer redacts from every run. */
  secrets?: string[];
  /** The writer over `records`, to pin its process identity or its clock; `secrets` is then ignored. */
  writer?: RecordsWriter;
  log?: Logger;
};

function setup<B extends InMemoryBoard = InMemoryBoard>(cards: StoredCard[], dispatcherConfig = config(), options: SetupOptions<B> = {}) {
  const board = options.board ?? (new InMemoryBoard(STATES, LABELS, cards) as B);
  const base = new FakeBase();
  const runner = new ControlledRunner(base);
  const dir = options.records ?? recordsDir();
  const dispatcher = new Dispatcher(board, runner, dispatcherConfig, {
    base,
    records: options.writer ?? new RecordsWriter({ dir, secrets: options.secrets }),
    boardId: BOARD_ID,
    repositories: ["acme/menu" as Repository],
    pollIntervalMs: POLL_INTERVAL_MS,
    dashboardUrl: options.dashboardUrl,
    publisher: options.publisher,
    integration: options.integration,
    log: options.log ?? silent,
  });
  return { board, base, runner, dispatcher, reader: new RecordsReader({ dir }) };
}

describe("Dispatcher", () => {
  it("refreshes the base once per tick, before the first agent of that tick starts", async () => {
    const { base, runner, dispatcher } = setup([card("1"), card("2")]);

    await dispatcher.tick();

    expect(base.refreshes).toBe(1);
    expect(runner.runs.map((run) => run.refreshesBefore)).toEqual([1, 1]);
  });

  it("leaves the base alone on a tick that starts no agent", async () => {
    const { base, dispatcher } = setup([card("1", { state: "Backlog" })]);

    await dispatcher.tick();

    expect(base.refreshes).toBe(0);
  });

  it("starts no agent on a stale base: cards stay ready and the next tick tries again", async () => {
    const errors: string[] = [];
    const { board, base, runner, dispatcher } = setup([card("1")], config(), { log: { ...silent, error: (message: string) => errors.push(message) } });
    base.failure = new Error("could not fetch the base branch origin/main: offline");

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(runner.runs).toHaveLength(0);
    expect(errors).toEqual(["MEN-1: could not fetch the base branch origin/main: offline"]);

    base.failure = undefined;
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(runner.runFor("1").refreshesBefore).toBe(1);
  });

  it("hands a standalone card's builder its own agent branch, forked from the fetched base", async () => {
    const { runner, reader, dispatcher } = setup([card("1", { key: "MEN-12" as CardKey })]);

    await dispatcher.tick();

    expect(runner.runFor("1").job).toMatchObject({ branch: "agent/men-12", base: "origin/main" });
    expect((await reader.readRun("acme/menu/MEN-12/1"))?.run.branch).toBe("agent/men-12");
  });

  it("claims a delegated card in a trigger state and starts the rule's agent", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(runner.runs).toHaveLength(1);
    expect(runner.runFor("1").job.rule.role).toBe("builder");
  });

  it("ignores cards without the dispatch label", async () => {
    const { board, runner, dispatcher } = setup([card("1", { labels: [] })]);

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(runner.runs).toHaveLength(0);
  });

  it("starts a card only once across ticks", async () => {
    const { runner, dispatcher } = setup([card("1")]);

    await dispatcher.tick();
    await dispatcher.tick();

    expect(runner.runs).toHaveLength(1);
  });

  it("never runs more agents than maxConcurrent and picks up the rest once a slot frees", async () => {
    const { board, runner, dispatcher } = setup([card("1"), card("2"), card("3")], config({ maxConcurrent: 2 }));

    await dispatcher.tick();
    expect(runner.runs).toHaveLength(2);
    expect(board.card(cardId("3")).state).toBe("Ready");

    runner.runFor("1").finish(outcome("done"));
    // The slot frees once the run is closed, a little after the card has moved.
    await vi.waitFor(async () => {
      await dispatcher.tick();
      expect(runner.runs).toHaveLength(3);
    });
    expect(board.card(cardId("3")).state).toBe("In Progress");
  });

  it("moves a finished card to the success state and posts the agent's report", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done", "Added the endpoint and its tests."));
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("In Review");
    expect(board.comments).toEqual([
      expect.objectContaining({ markdown: expect.stringContaining("Run started") }),
      expect.objectContaining({ cardId: "1", author: "builder", markdown: expect.stringContaining("Added the endpoint") }),
    ]);
    expect(board.comments.at(-1)?.markdown).toContain("`agent/men-1`");
    expect(board.comments.at(-1)?.markdown).toContain("`012345678`");
  });

  it("moves a card the agent reports as blocked to the failure state", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("blocked", "Which currency should totals use?"));
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Which currency");
  });

  it("moves the card to the failure state and explains why when the agent crashes", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").crash(new Error("sandbox could not start"));
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toBe("Agent failed: sandbox could not start");
  });

  it("stops the agent when a human moves the card out of the claim state, and leaves the card where the human put it", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    await board.moveCard(cardId("1"), "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.card(cardId("1")).state).toBe("Backlog");
    expect(board.comments.at(-1)?.markdown).toBe('Agent stopped: card was moved to "Backlog".');
  });

  it("stops the agent when a human stops delegating the card, saying so rather than that the card moved", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    board.add({ ...board.card(cardId("1")), labels: [] });
    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(board.comments.at(-1)?.markdown).toBe('Agent stopped: card in "In Progress" is no longer delegated to agents.');
  });

  it("says plainly the card left the dispatcher's states when the board can no longer find it", async () => {
    class ForgetfulBoard extends InMemoryBoard {
      override async listCards(query: CardQuery): Promise<CardListing> {
        return { ...(await super.listCards(query)), departed: [] };
      }
    }
    const { board, dispatcher } = setup([], config(), { board: new ForgetfulBoard(STATES, LABELS, [card("1")]) });
    await dispatcher.tick();

    await board.moveCard(cardId("1"), "Done");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(board.comments.at(-1)?.markdown).toBe("Agent stopped: card left the states the dispatcher watches.");
  });

  it("names the watched state a running card was moved to, and why the board ignores it there", async () => {
    const { board, runner, dispatcher } = setup([], config(), { board: new OwnershipBoard(STATES, LABELS, [card("1")]) });
    await dispatcher.tick();

    // The human moved the card back without clearing its Driver: the board now ignores it.
    await board.moveCard(cardId("1"), "Ready");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(board.comments.at(-1)?.markdown).toBe('Agent stopped: card was moved to "Ready" (ignored: Driver present).');
  });

  it("names the watched state a running card was moved to when the board would dispatch it there", async () => {
    const { board, dispatcher } = setup([card("1")], config({ rules: [builder, reviewer] }));
    await dispatcher.tick();

    await board.moveCard(cardId("1"), "In Review");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(board.comments.filter((comment) => comment.markdown.startsWith("Agent stopped")).map((comment) => comment.markdown)).toEqual([
      'Agent stopped: card was moved to "In Review".',
    ]);
  });

  it("ignores a Ready card with a blocker not in the done state, and claims it once the blocker is done", async () => {
    const blocker = (state: string) => ({ key: "MEN-9" as CardKey, state });
    const { board, runner, dispatcher } = setup([card("1", { blockedBy: [blocker("Ready")] })]);

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(runner.runs).toHaveLength(0);

    // On the next poll the blocker is gone: the card is claimed like any other.
    board.add({ ...board.card(cardId("1")), blockedBy: [] });
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(runner.runs).toHaveLength(1);
  });

  it("ignores a card while any of its blockers is open, and claims it once every blocker reaches the done state", async () => {
    const blocker = (state: string) => ({ key: "MEN-9" as CardKey, state });
    const { board, runner, dispatcher } = setup([card("1", { blockedBy: [blocker("In Progress"), blocker("Done")] })]);

    await dispatcher.tick();
    expect(runner.runs).toHaveLength(0);

    board.add({ ...board.card(cardId("1")), blockedBy: [blocker("Done"), blocker("Done")] });
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(runner.runs).toHaveLength(1);
  });

  it("leaves a card whose harness cannot run on its sandbox target in its trigger state, never claiming it", async () => {
    const { board, runner, dispatcher } = setup([], config(), {
      board: new ClaimBoard(STATES, LABELS, [card("1", { labels: ["agent", "agent:cloud"] }), card("2")]),
    });
    runner.targets = ["local"];

    await dispatcher.tick();
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(board.claims.map((claim) => claim.cardId)).toEqual(["2"]);
    expect(board.comments.map((comment) => comment.cardId)).toEqual(["2"]);
    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["2"]);
  });

  it("moves a stale claim to the failure state with a comment instead of re-running the agent", async () => {
    const { board, runner, dispatcher } = setup([card("1", { state: "In Progress" })]);

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(runner.runs).toHaveLength(0);
    expect(board.comments.at(-1)?.markdown).toContain("No agent is working on this card");
  });

  it("publishes a done outcome and links the pull request in the comment before moving the card", async () => {
    const publisher = new FakePublisher();
    const { board, runner, dispatcher } = setup([card("1")], config(), { publisher });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    await dispatcher.idle();

    expect(publisher.calls).toHaveLength(1);
    expect(publisher.calls[0]?.card.id).toBe("1");
    expect(publisher.calls[0]?.outcome.branch).toBe("agent/men-1");
    expect(board.comments.at(-1)?.markdown).toContain("https://github.com/Sy1v4in/psst/pull/9");
    expect(board.card(cardId("1")).state).toBe("In Review");
  });

  it("moves a card to the failure state when publishing fails, without re-running the agent", async () => {
    const publisher = new FakePublisher();
    publisher.failWith = new Error("rate limited");
    const { board, runner, dispatcher } = setup([card("1")], config(), { publisher });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toBe("Publishing failed: rate limited");
    await dispatcher.tick();
    expect(runner.runs).toHaveLength(1);
  });

  it("writes ownership markers through the board's claim step when it has one", async () => {
    const { board, dispatcher } = setup([], config(), { board: new ClaimBoard(STATES, LABELS, [card("1")]) });

    await dispatcher.tick();

    expect(board.claims).toEqual([{ cardId: "1", driver: "sonnet@claude" }]);
  });

  it("sends cards carrying the cloud label to the cloud sandbox", async () => {
    const { runner, dispatcher } = setup([card("1"), card("2", { labels: ["agent", "agent:cloud"] })]);

    await dispatcher.tick();

    expect(runner.runFor("1").job.target).toBe("local");
    expect(runner.runFor("2").job.target).toBe("cloud");
  });

  it("chains agents when one rule's success state is another rule's trigger", async () => {
    const { board, runner, dispatcher } = setup([card("1")], config({ rules: [builder, reviewer] }));

    await dispatcher.tick();
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Reviewing");
    expect(runner.runs.map((entry) => entry.job.rule.role)).toEqual(["builder", "reviewer"]);
  });

  it("stopAll aborts running agents and reports on their cards without moving them", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    await dispatcher.stopAll("the dispatcher was shut down");

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(board.comments.at(-1)?.markdown).toBe("Agent stopped: the dispatcher was shut down.");
  });

  it("keeps dispatching other cards when the board rejects an update for one of them", async () => {
    class FlakyBoard extends InMemoryBoard {
      override async moveCard(cardId: CardId, state: string): Promise<void> {
        if (cardId === "1") throw new Error("rate limited");
        return super.moveCard(cardId, state);
      }
    }
    const { board, runner, dispatcher } = setup([], config(), { board: new FlakyBoard(STATES, LABELS, [card("1"), card("2")]) });

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(runner.runs.map((entry) => entry.job.card.id)).toEqual(["2"]);
  });
});

describe("Spec structure", () => {
  it("ignores a Ready spec without autopilot as `spec without autopilot`", async () => {
    const { board, runner, reader, dispatcher } = setup([card("1", { hasSubCards: true })]);

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(runner.runs).toHaveLength(0);
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toEqual([
      { repository: "acme/menu", cardKey: "MEN-1", title: "Card 1", verdict: "ignored", reason: "spec without autopilot" },
    ]);
  });

  it("claims a Ready spec with autopilot into In progress, running no builder and announcing it", async () => {
    const { board, runner, dispatcher } = setup(
      [card("1", { hasSubCards: true, labels: ["agent", "autopilot"] })],
      config(),
      publishing(),
    );

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(runner.runs).toHaveLength(0);
    expect(board.comments.map((comment) => comment.markdown)).toEqual([
      "**Spec started:** `MEN-1` -> `In Progress`\nThis card has sub-cards and is never built as a unit; its sub-cards carry the work.",
    ]);
  });

  it("claims a spec without writing ownership markers", async () => {
    const { board, runner, dispatcher } = setup([], config(), {
      board: new ClaimBoard(STATES, LABELS, [card("1", { hasSubCards: true, labels: ["agent", "autopilot"] })]),
      ...publishing(),
    });

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(board.claims).toEqual([]);
    expect(runner.runs).toHaveLength(0);
  });

  it("never turns a spec in its claim state into a stale claim", async () => {
    const comments: { cardId: string; author: string; markdown: string }[] = [];
    class SpecBoard extends InMemoryBoard {
      override async comment(cardId: CardId, markdown: string, author: string): Promise<void> {
        comments.push({ cardId, author, markdown });
        return super.comment(cardId, markdown, author);
      }
    }
    const { board, runner, dispatcher } = setup(
      [],
      config(),
      { board: new SpecBoard(STATES, LABELS, [card("1", { state: "In Progress", hasSubCards: true })]) },
    );

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(runner.runs).toHaveLength(0);
    expect(comments).toEqual([]);
  });

  it("ignores a sub-card that has sub-cards of its own as `nested spec`", async () => {
    const { board, runner, reader, dispatcher } = setup(
      [
        card("1", {
          parent: { id: cardId("9"), key: "MEN-9" as CardKey, state: "In Progress" },
          hasSubCards: true,
        }),
      ],
      config(),
      publishing(),
    );

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(runner.runs).toHaveLength(0);
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toEqual([
      { repository: "acme/menu", cardKey: "MEN-1", title: "Card 1", verdict: "ignored", reason: "nested spec" },
    ]);
  });

  it("ignores a spec and its sub-cards as `publishing disabled` when there is no publisher", async () => {
    const { board, runner, reader, dispatcher } = setup([
      card("1", { hasSubCards: true, labels: ["agent", "autopilot"] }),
      card("2", { parent: { id: cardId("1"), key: "MEN-1" as CardKey, state: "In Progress" } }),
      card("3"),
    ]);

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(board.card(cardId("2")).state).toBe("Ready");
    expect(board.card(cardId("3")).state).toBe("In Progress");
    expect(runner.runs.map((entry) => entry.job.card.id)).toEqual(["3"]);
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toEqual(
      expect.arrayContaining([
        { repository: "acme/menu", cardKey: "MEN-1", title: "Card 1", verdict: "ignored", reason: "publishing disabled" },
        { repository: "acme/menu", cardKey: "MEN-2", title: "Card 2", verdict: "ignored", reason: "publishing disabled" },
      ]),
    );
  });

  it("builds a sub-card alongside a standalone card on a publishing repository", async () => {
    const { board, runner, dispatcher } = setup(
      [card("1", { parent: { id: cardId("9"), key: "MEN-9" as CardKey, state: "In Progress" } }), card("2")],
      config(),
      publishing(),
    );

    await dispatcher.tick();

    expect(runner.runs.map((entry) => entry.job.card.id)).toEqual(["1", "2"]);
    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(board.card(cardId("2")).state).toBe("In Progress");
  });
});

describe("Dispatcher records", () => {
  it("opens a run when it claims a card, identified by repository, card key and run number", async () => {
    const { reader, dispatcher } = setup([card("1", { title: "Add the endpoint", url: "https://linear.app/x/MEN-1" })]);

    await dispatcher.tick();

    const runs = await reader.listRuns();
    expect(runs).toEqual([
      expect.objectContaining({
        id: "acme/menu/MEN-1/1",
        repository: "acme/menu",
        cardKey: "MEN-1",
        cardTitle: "Add the endpoint",
        cardUrl: "https://linear.app/x/MEN-1",
        boardId: "linear:MEN",
        n: 1,
        role: "builder",
        harness: "claude",
        model: "sonnet",
        target: "local",
        branch: "agent/men-1",
        commits: [],
      }),
    ]);
    expect(runs[0]?.outcome).toBeUndefined();
    expect(runs[0]?.endedAt).toBeUndefined();
  });

  it("gives a card's next run the next number, keeping the earlier one", async () => {
    const { board, runner, reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();
    runner.runFor("1").finish(outcome("blocked"));
    await dispatcher.idle();

    await board.moveCard(cardId("1"), "Ready");
    await dispatcher.tick();

    expect((await reader.listRuns()).map((run) => run.id).sort()).toEqual(["acme/menu/MEN-1/1", "acme/menu/MEN-1/2"]);
  });

  it("never shares a run between cards with the same key in two repositories", async () => {
    const { reader, dispatcher } = setup([card("1", { key: "12" as CardKey, repository: "acme/menu" as Repository }), card("2", { key: "12" as CardKey, repository: "acme/psst" as Repository })]);

    await dispatcher.tick();

    expect((await reader.listRuns()).map((run) => run.id).sort()).toEqual(["acme/menu/12/1", "acme/psst/12/1"]);
  });

  it("closes a published run as done with its branch, commits, pull request and summary", async () => {
    const { runner, reader, dispatcher } = setup([card("1")], config(), publishing());
    await dispatcher.tick();

    runner.runFor("1").finish({ status: "done", summary: "Added the endpoint.", branch: "spec/orders", commits: ["abc123"] });
    await dispatcher.idle();

    const run = (await reader.readRun("acme/menu/MEN-1/1"))?.run;
    expect(run).toMatchObject({
      outcome: "done",
      branch: "spec/orders",
      commits: ["abc123"],
      pullRequestUrl: "https://github.com/Sy1v4in/psst/pull/9",
      summary: "Added the endpoint.",
    });
    expect(run?.endedAt).toBeDefined();
  });

  it("closes a run the agent reports as blocked as blocked, with the agent's summary", async () => {
    const { runner, reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("blocked", "Which currency should totals use?"));
    await dispatcher.idle();

    expect((await reader.readRun("acme/menu/MEN-1/1"))?.run).toMatchObject({
      outcome: "blocked",
      commits: ["0123456789abcdef"],
      summary: "Which currency should totals use?",
    });
  });

  it("closes a run whose agent crashed as failed, naming the error", async () => {
    const { runner, reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").crash(new Error("sandbox could not start"));
    await dispatcher.idle();

    expect((await reader.readRun("acme/menu/MEN-1/1"))?.run).toMatchObject({
      outcome: "failed",
      summary: "Agent failed: sandbox could not start",
    });
  });

  it("closes a run whose publishing failed as failed, keeping the agent's work and saying publishing failed", async () => {
    const publisher = new FakePublisher();
    publisher.failWith = new Error("rate limited");
    const { runner, reader, dispatcher } = setup([card("1")], config(), { publisher });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    await dispatcher.idle();

    const run = (await reader.readRun("acme/menu/MEN-1/1"))?.run;
    expect(run).toMatchObject({
      outcome: "failed",
      branch: "agent/men-1",
      commits: ["0123456789abcdef"],
      summary: "Publishing failed: rate limited",
    });
    expect(run?.pullRequestUrl).toBeUndefined();
  });

  it("closes a run whose card was moved as stopped", async () => {
    const { board, reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    await board.moveCard(cardId("1"), "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    expect((await reader.readRun("acme/menu/MEN-1/1"))?.run).toMatchObject({
      outcome: "stopped",
      summary: 'Agent stopped: card was moved to "Backlog"',
    });
  });

  it("closes a run stopped by a graceful shutdown as stopped", async () => {
    const { reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    await dispatcher.stopAll("the dispatcher was shut down");

    expect((await reader.readRun("acme/menu/MEN-1/1"))?.run).toMatchObject({
      outcome: "stopped",
      summary: "Agent stopped: the dispatcher was shut down",
    });
  });

  it("announces the run on the card at claim with its id, driver and sandbox target", async () => {
    const { board, dispatcher } = setup([card("1"), card("2", { labels: ["agent", "agent:cloud"] })]);

    await dispatcher.tick();

    expect(board.comments).toEqual([
      { cardId: "1", author: "builder", markdown: "**Run started:** `acme/menu/MEN-1/1`\n**Driver:** `sonnet@claude`\n**Sandbox:** local" },
      { cardId: "2", author: "builder", markdown: "**Run started:** `acme/menu/MEN-2/1`\n**Driver:** `sonnet@claude`\n**Sandbox:** cloud" },
    ]);
  });

  const RUN_LINK = "[Open the run](http://localhost:4300/runs/acme/menu/MEN-1/1)";

  it("ends the \"Run started\" comment with the run link when a dashboard URL is set", async () => {
    const { board, dispatcher } = setup([card("1")], config(), { dashboardUrl: "http://localhost:4300/" });

    await dispatcher.tick();

    expect(board.comments.at(-1)?.markdown).toBe(
      `**Run started:** \`acme/menu/MEN-1/1\`\n**Driver:** \`sonnet@claude\`\n**Sandbox:** local\n\n${RUN_LINK}`,
    );
  });

  type Ending = (env: ReturnType<typeof setup>) => Promise<void>;
  const endings: [string, Ending][] = [
    ["a done outcome", async ({ runner }) => runner.runFor("1").finish(outcome("done"))],
    ["a blocked outcome", async ({ runner }) => runner.runFor("1").finish(outcome("blocked"))],
    ["an agent failure", async ({ runner }) => runner.runFor("1").crash(new Error("sandbox could not start"))],
    ["a stop", async ({ dispatcher }) => dispatcher.stopAll("the dispatcher was shut down")],
  ];

  it.each(endings)("ends the comment about %s with the run link", async (_name, end) => {
    const env = setup([card("1")], config(), { dashboardUrl: "http://localhost:4300" });
    await env.dispatcher.tick();

    await end(env);
    await env.dispatcher.idle();

    expect(env.board.comments).toHaveLength(2);
    expect(env.board.comments.at(-1)?.markdown).toMatch(new RegExp(`\\n\\n${RUN_LINK.replace(/[[\]().]/g, "\\$&")}$`));
  });

  it("ends the publishing failure comment with the run link", async () => {
    const publisher = new FakePublisher();
    publisher.failWith = new Error("rate limited");
    const { board, runner, dispatcher } = setup([card("1")], config(), { publisher, dashboardUrl: "http://localhost:4300" });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(board.comments.at(-1)?.markdown).toBe(`Publishing failed: rate limited\n\n${RUN_LINK}`);
  });

  /** The run's timeline as `source kind: text` lines, which is what the run page shows. */
  async function timelineOf(reader: RecordsReader, id = "acme/menu/MEN-1/1"): Promise<string[]> {
    const timeline = (await reader.readRun(id))?.timeline ?? [];
    return timeline.map((event) => `${event.source} ${event.kind}: ${event.text}`);
  }

  it("records the dispatcher's events of a published run in order", async () => {
    const { runner, reader, dispatcher } = setup([card("1")], config(), publishing());
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(await timelineOf(reader)).toEqual([
      'dispatcher claim: Claimed: "Ready" -> "In Progress" (sonnet@claude, local sandbox)',
      'dispatcher comment: Posted "Run started"',
      "dispatcher outcome: Agent reported done",
      "dispatcher publish: Published https://github.com/Sy1v4in/psst/pull/9",
      "dispatcher comment: Posted the agent's report",
      'dispatcher move: Moved to "In Review"',
    ]);
  });

  it("records a publishing failure on the timeline", async () => {
    const publisher = new FakePublisher();
    publisher.failWith = new Error("rate limited");
    const { runner, reader, dispatcher } = setup([card("1")], config(), { publisher });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect((await timelineOf(reader)).slice(2)).toEqual([
      "dispatcher outcome: Agent reported done",
      "dispatcher publish: Publishing failed: rate limited",
      'dispatcher comment: Posted "Publishing failed"',
      'dispatcher move: Moved to "Blocked"',
    ]);
  });

  it("records an agent crash on the timeline", async () => {
    const { runner, reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").crash(new Error("sandbox could not start"));
    await dispatcher.idle();

    expect((await timelineOf(reader)).slice(2)).toEqual([
      "dispatcher outcome: Agent failed: sandbox could not start",
      'dispatcher comment: Posted "Agent failed"',
      'dispatcher move: Moved to "Blocked"',
    ]);
  });

  it("records a cancellation on the timeline, without moving the card", async () => {
    const { board, reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    await board.moveCard(cardId("1"), "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    expect((await timelineOf(reader)).slice(2)).toEqual([
      'dispatcher cancel: Agent stopped: card was moved to "Backlog"',
      'dispatcher comment: Posted "Agent stopped"',
    ]);
  });

  it("mixes the agent's events with the dispatcher's, in the order they happened", async () => {
    const { runner, reader, dispatcher } = setup([card("1")], config(), publishing());
    await dispatcher.tick();
    const { job } = runner.runFor("1");

    // As the runner forwards Sandcastle's stream: without waiting for each write.
    void job.run?.append({ source: "agent", kind: "text", text: "Reading the card." });
    void job.run?.append({ source: "agent", kind: "tool", tool: "Bash", text: "npm test" });
    void job.run?.append({ source: "agent", kind: "raw", text: '{"type":"result"}' });
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(await timelineOf(reader)).toEqual([
      'dispatcher claim: Claimed: "Ready" -> "In Progress" (sonnet@claude, local sandbox)',
      'dispatcher comment: Posted "Run started"',
      "agent text: Reading the card.",
      "agent tool: npm test",
      'agent raw: {"type":"result"}',
      "dispatcher outcome: Agent reported done",
      "dispatcher publish: Published https://github.com/Sy1v4in/psst/pull/9",
      "dispatcher comment: Posted the agent's report",
      'dispatcher move: Moved to "In Review"',
    ]);
  });

  it("redacts the gateway credential from every event, the dispatcher's own included", async () => {
    const { runner, reader, dispatcher } = setup([card("1")], config(), { secrets: ["sk-ant-api03-secret"] });
    await dispatcher.tick();
    const { job } = runner.runFor("1");

    await job.run?.append({ source: "agent", kind: "text", text: "export ANTHROPIC_API_KEY=sk-ant-api03-secret" });
    await job.run?.append({ source: "agent", kind: "tool", tool: "sk-ant-api03-secret", text: "curl -H 'x-api-key: sk-ant-api03-secret'" });
    runner.runFor("1").crash(new Error("401 for key sk-ant-api03-secret"));
    await dispatcher.idle();

    const timeline = (await reader.readRun("acme/menu/MEN-1/1"))?.timeline ?? [];
    expect(JSON.stringify(timeline)).not.toContain("sk-ant-api03-secret");
    expect(timeline.slice(2).map(({ kind, tool, text }) => ({ kind, tool, text }))).toEqual([
      { kind: "text", tool: undefined, text: "export ANTHROPIC_API_KEY=[redacted]" },
      { kind: "tool", tool: "[redacted]", text: "curl -H 'x-api-key: [redacted]'" },
      { kind: "outcome", tool: undefined, text: "Agent failed: 401 for key [redacted]" },
      { kind: "comment", tool: undefined, text: 'Posted "Agent failed"' },
      { kind: "move", tool: undefined, text: 'Moved to "Blocked"' },
    ]);
  });

  it("redacts the credentials a run injects into its sandbox from then on, without touching other runs", async () => {
    const { runner, reader, dispatcher } = setup([card("1"), card("2")]);
    await dispatcher.tick();

    runner.runFor("1").job.run?.addSecrets(["iap-bearer-for-run-1"]);
    await runner.runFor("1").job.run?.append({ source: "agent", kind: "raw", text: "Bearer iap-bearer-for-run-1, attempt 1" });
    await runner.runFor("2").job.run?.append({ source: "agent", kind: "raw", text: "iap-bearer-for-run-1" });

    expect((await timelineOf(reader, "acme/menu/MEN-1/1")).at(-1)).toBe("agent raw: Bearer [redacted], attempt 1");
    expect((await timelineOf(reader, "acme/menu/MEN-2/1")).at(-1)).toBe("agent raw: iap-bearer-for-run-1");
  });

  it("keeps the run's transcript once the run is over, with no injected secret in it", async () => {
    const { runner, reader, dispatcher } = setup([card("1")], config(), { secrets: ["sk-ant-api03-secret"] });
    await dispatcher.tick();
    const sink = runner.runFor("1").job.run!;
    sink.addSecrets(["iap-bearer-for-run-1"]);
    // What the harness's session store captures at the end of the agent's session.
    mkdirSync(join(sink.transcriptDir, "-repo"), { recursive: true });
    writeFileSync(join(sink.transcriptDir, "-repo", "0b1c.jsonl"), '{"env":"sk-ant-api03-secret iap-bearer-for-run-1"}\n');

    expect((await reader.readTranscript("acme/menu/MEN-1/1"))?.transcript).toBeNull();
    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    await dispatcher.idle();

    expect((await reader.readTranscript("acme/menu/MEN-1/1"))?.transcript).toBe('{"env":"[redacted] [redacted]"}\n');
  });

  it("runs the agent and reports on the card when the records cannot be written", async () => {
    const notADirectory = join(recordsDir(), "file");
    writeFileSync(notADirectory, "");
    const warnings: string[] = [];
    const { board, runner, dispatcher } = setup([card("1")], config(), {
      records: notADirectory,
      dashboardUrl: "http://localhost:4300",
      log: { ...silent, warn: (message: string) => warnings.push(message) },
    });

    await dispatcher.tick();
    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    await dispatcher.idle();

    expect(warnings).toEqual([
      expect.stringMatching(/^MEN-1: could not record the run: /),
      expect.stringMatching(/^could not record the dispatcher status: /),
    ]);
    expect(board.comments.map((comment) => comment.markdown)).toEqual([
      "**Run started**\n**Driver:** `sonnet@claude`\n**Sandbox:** local",
      expect.stringContaining("Added the endpoint."),
    ]);
    expect(board.comments.at(-1)?.markdown).not.toContain("Open the run");
    expect(board.card(cardId("1")).state).toBe("In Review");
  });

  it("keeps the run when the \"Run started\" comment is refused", async () => {
    class RefusesFirstComment extends InMemoryBoard {
      private refused = false;
      override async comment(cardId: CardId, markdown: string, author: string): Promise<void> {
        if (!this.refused) {
          this.refused = true;
          throw new Error("rate limited");
        }
        return super.comment(cardId, markdown, author);
      }
    }
    const warnings: string[] = [];
    const { board, runner, reader, dispatcher } = setup([], config(), {
      board: new RefusesFirstComment(STATES, LABELS, [card("1")]),
      log: { ...silent, warn: (message: string) => warnings.push(message) },
    });

    await dispatcher.tick();
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(warnings).toEqual(["MEN-1: could not announce the run: rate limited"]);
    expect(board.card(cardId("1")).state).toBe("In Review");
    expect((await reader.readRun("acme/menu/MEN-1/1"))?.run.outcome).toBe("done");
  });

  it("still closes the run when the board refuses the final update", async () => {
    class ReadOnlyAfterClaim extends InMemoryBoard {
      override async comment(): Promise<void> {
        throw new Error("rate limited");
      }
    }
    const { runner, reader, dispatcher } = setup([], config(), { board: new ReadOnlyAfterClaim(STATES, LABELS, [card("1")]) });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("blocked", "Stuck."));
    await dispatcher.idle();

    expect((await reader.readRun("acme/menu/MEN-1/1"))?.run.outcome).toBe("blocked");
  });
});

describe("Dispatcher status", () => {
  it("records the board's status every tick: repositories, process, poll interval and slots", async () => {
    const { reader, dispatcher } = setup([card("1"), card("2", { state: "Backlog" })], config({ maxConcurrent: 3 }));
    const before = Date.now();

    await dispatcher.tick();

    const status = await reader.readStatus(BOARD_ID);
    expect(status).toMatchObject({
      boardId: BOARD_ID,
      repositories: ["acme/menu"],
      host: hostname(),
      pid: process.pid,
      pollIntervalMs: POLL_INTERVAL_MS,
      slots: { used: 1, max: 3 },
      baseFetch: "ok",
    });
    expect(Date.parse(status?.lastTickAt ?? "")).toBeGreaterThanOrEqual(before);
    expect(status).not.toHaveProperty("lastPollFailure");
  });

  it("gives a running card its run, and a card left without a free slot the reason it waits", async () => {
    const { reader, dispatcher } = setup([card("1"), card("2")], config({ maxConcurrent: 1 }));

    await dispatcher.tick();

    expect((await reader.readStatus(BOARD_ID))?.verdicts).toEqual([
      { repository: "acme/menu", cardKey: "MEN-1", title: "Card 1", verdict: "running", runId: "acme/menu/MEN-1/1" },
      { repository: "acme/menu", cardKey: "MEN-2", title: "Card 2", verdict: "waiting", reason: "no free slot" },
    ]);
  });

  it("gives every trigger-state card it leaves alone the reason it is ignored, the board's and its own", async () => {
    const { board, runner, reader, dispatcher } = setup([], config(), {
      board: new OwnershipBoard(STATES, LABELS, [
        card("1"),
        card("2", { labels: [] }),
        card("3", { labels: ["agent", "agent:cloud"] }),
        card("4", { state: "Backlog", labels: [] }),
        card("5", { blockedBy: [{ key: "MEN-9" as CardKey, state: "Ready" }] }),
      ]),
    });
    runner.targets = ["local"];
    await dispatcher.tick();
    runner.runFor("1").finish(outcome("blocked"));
    await dispatcher.idle();
    // Back to the trigger state with the Driver of its first run left.
    await board.moveCard(cardId("1"), "Ready");

    await dispatcher.tick();

    const verdicts = (await reader.readStatus(BOARD_ID))?.verdicts;
    expect(verdicts).toHaveLength(4);
    expect(verdicts).toEqual(
      expect.arrayContaining([
        { repository: "acme/menu", cardKey: "MEN-1", title: "Card 1", verdict: "ignored", reason: "Driver present" },
        { repository: "acme/menu", cardKey: "MEN-2", title: "Card 2", verdict: "ignored", reason: "not delegated" },
        { repository: "acme/menu", cardKey: "MEN-3", title: "Card 3", verdict: "ignored", reason: "sandbox target not supported by the rule's harness" },
        { repository: "acme/menu", cardKey: "MEN-5", title: "Card 5", verdict: "ignored", reason: "open blocker" },
      ]),
    );
  });

  it("gives a card whose claim the board refused the reason it waits, and starts it once the board accepts", async () => {
    class RefusingBoard extends InMemoryBoard {
      refusal?: Error = new Error("Linear API error (HTTP 503): service unavailable\nretry later");
      override async moveCard(cardId: CardId, state: string): Promise<void> {
        if (this.refusal) throw this.refusal;
        return super.moveCard(cardId, state);
      }
    }
    const board = new RefusingBoard(STATES, LABELS, [card("1")]);
    const { reader, dispatcher } = setup([], config(), { board });

    await dispatcher.tick();

    expect((await reader.readStatus(BOARD_ID))?.verdicts).toEqual([
      {
        repository: "acme/menu",
        cardKey: "MEN-1",
        title: "Card 1",
        verdict: "waiting",
        reason: "claim failed: Linear API error (HTTP 503): service unavailable",
      },
    ]);

    board.refusal = undefined;
    await dispatcher.tick();

    expect((await reader.readStatus(BOARD_ID))?.verdicts).toMatchObject([{ cardKey: "MEN-1", verdict: "running" }]);
  });

  it("does not report a running card as ignored while its agent is being stopped", async () => {
    const { board, reader, dispatcher } = setup([], config(), { board: new OwnershipBoard(STATES, LABELS, [card("1")]) });
    await dispatcher.tick();

    await board.moveCard(cardId("1"), "Ready");
    await dispatcher.tick();

    const verdicts = (await reader.readStatus(BOARD_ID))?.verdicts ?? [];
    expect(verdicts.filter((verdict) => verdict.cardKey === "MEN-1")).toHaveLength(1);
  });

  it("reports a failing base fetch, and the cards it holds back, until a fetch succeeds", async () => {
    const { base, reader, dispatcher } = setup([card("1"), card("2")]);
    base.failure = new Error("could not fetch the base branch origin/main: offline");

    await dispatcher.tick();

    expect(await reader.readStatus(BOARD_ID)).toMatchObject({
      baseFetch: "failed",
      verdicts: [
        { cardKey: "MEN-1", verdict: "waiting", reason: "base fetch failing" },
        { cardKey: "MEN-2", verdict: "waiting", reason: "base fetch failing" },
      ],
    });

    base.failure = undefined;
    await dispatcher.tick();

    expect(await reader.readStatus(BOARD_ID)).toMatchObject({
      baseFetch: "ok",
      verdicts: [{ cardKey: "MEN-1", verdict: "running" }, { cardKey: "MEN-2", verdict: "running" }],
    });
  });

  it("records a failed poll with its message and how many polls failed in a row, until a poll succeeds", async () => {
    class FlakyBoard extends InMemoryBoard {
      failure?: Error;
      override async listCards(query: CardQuery): Promise<CardListing> {
        if (this.failure) throw this.failure;
        return super.listCards(query);
      }
    }
    const board = new FlakyBoard(STATES, LABELS, [card("1")]);
    const { reader, dispatcher } = setup([], config(), { board });
    await dispatcher.tick();
    board.failure = new Error("fetch failed");

    await expect(dispatcher.tick()).rejects.toThrow("fetch failed");
    await expect(dispatcher.tick()).rejects.toThrow("fetch failed");

    const failing = await reader.readStatus(BOARD_ID);
    expect(failing).toMatchObject({
      lastPollFailure: { message: "fetch failed", count: 2 },
      slots: { used: 1, max: 2 },
      verdicts: [{ cardKey: "MEN-1", verdict: "running" }],
    });
    expect(Date.parse(failing?.lastPollFailure?.at ?? "")).not.toBeNaN();

    board.failure = undefined;
    await dispatcher.tick();

    expect(await reader.readStatus(BOARD_ID)).not.toHaveProperty("lastPollFailure");
  });

  it("drops a finished run from the running cards at the next tick", async () => {
    const { runner, reader, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    await dispatcher.tick();

    expect(await reader.readStatus(BOARD_ID)).toMatchObject({ slots: { used: 0, max: 2 }, verdicts: [] });
  });
});

describe("Board guard", () => {
  /** A live process on this host that is not the test's own. */
  const otherLivePid = process.ppid;

  /** A process id that was alive a moment ago and has exited. */
  function deadPid(): number {
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    if (pid === undefined) throw new Error("could not spawn a short-lived process");
    return pid;
  }

  /** A first dispatcher that ticked on the board `ageMs` ago, from process `pid` on `host`. */
  async function watchedBy(dir: string, { pid, host = hostname(), ageMs = 0 }: { pid: number; host?: string; ageMs?: number }) {
    const writer = new RecordsWriter({ dir, pid, host, now: () => new Date(Date.now() - ageMs) });
    await setup([], config(), { records: dir, writer }).dispatcher.tick();
  }

  it("refuses a board whose status is fresh and was written by another live process on this host", async () => {
    const dir = recordsDir();
    await watchedBy(dir, { pid: otherLivePid });
    const { board, runner, dispatcher } = setup([card("1")], config(), { records: dir });

    await expect(dispatcher.takeBoard()).rejects.toThrow(
      `board ${BOARD_ID} is already watched by process ${otherLivePid} on ${hostname()}`,
    );
    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(runner.runs).toHaveLength(0);
  });

  it("takes a board whose status is older than two poll intervals, and records itself as its dispatcher", async () => {
    const dir = recordsDir();
    await watchedBy(dir, { pid: otherLivePid, ageMs: 2 * POLL_INTERVAL_MS + 1_000 });
    const { reader, dispatcher } = setup([], config(), { records: dir });

    await dispatcher.takeBoard();

    expect(await reader.readStatus(BOARD_ID)).toMatchObject({ pid: process.pid, host: hostname(), slots: { used: 0, max: 2 } });
  });

  it("takes a board whose fresh status was written by a process that has exited", async () => {
    const dir = recordsDir();
    await watchedBy(dir, { pid: deadPid() });
    const { reader, dispatcher } = setup([], config(), { records: dir });

    await dispatcher.takeBoard();

    expect((await reader.readStatus(BOARD_ID))?.pid).toBe(process.pid);
  });

  it("takes a board whose fresh status was written on another host, where it cannot tell whether the process lives", async () => {
    const dir = recordsDir();
    await watchedBy(dir, { pid: otherLivePid, host: "elsewhere.local" });
    const { reader, dispatcher } = setup([], config(), { records: dir });

    await dispatcher.takeBoard();

    expect((await reader.readStatus(BOARD_ID))?.host).toBe(hostname());
  });

  it("takes a board no dispatcher has watched yet", async () => {
    const { reader, dispatcher } = setup([]);

    await dispatcher.takeBoard();

    expect(await reader.readStatus(BOARD_ID)).toMatchObject({ boardId: BOARD_ID, verdicts: [] });
  });
});

describe("Startup sweep", () => {
  /** A previous dispatcher process on the board that started the agents of `cards` and died with them running. */
  async function diedRunning(dir: string, cards: StoredCard[]) {
    const previous = setup(cards, config({ maxConcurrent: cards.length }), { records: dir });
    await previous.dispatcher.tick();
    return previous;
  }

  it("closes the runs a previous process left open as interrupted, whatever their card's state, with a timeline event", async () => {
    const dir = recordsDir();
    const previous = await diedRunning(dir, [card("1"), card("2")]);
    await previous.board.moveCard(cardId("2"), "Ready");
    const { reader, dispatcher } = setup([], config(), { records: dir });

    await dispatcher.takeBoard();

    for (const id of ["acme/menu/MEN-1/1", "acme/menu/MEN-2/1"]) {
      const recorded = await reader.readRun(id);
      expect(recorded?.run).toMatchObject({ outcome: "interrupted", endedAt: expect.any(String) });
      expect(recorded?.timeline.at(-1)).toMatchObject({
        source: "dispatcher",
        kind: "outcome",
        text: "Interrupted: the dispatcher stopped while the run was open",
      });
    }
  });

  it("leaves the runs closed normally and the open runs of other boards untouched", async () => {
    const dir = recordsDir();
    const previous = await diedRunning(dir, [card("1")]);
    previous.runner.runFor("1").finish(outcome("done"));
    await previous.dispatcher.idle();
    const otherBoard = await new RecordsWriter({ dir }).openRun({
      repository: "acme/menu" as Repository,
      cardKey: "MEN-9" as CardKey,
      cardTitle: "Card 9",
      boardId: "github:acme/projects/3" as BoardId,
      role: "builder",
      harness: "claude",
      model: "sonnet",
      target: "local",
      branch: "agent/men-9",
    });
    const before = await previous.reader.readRun("acme/menu/MEN-1/1");
    const { reader, dispatcher } = setup([], config(), { records: dir });

    await dispatcher.takeBoard();

    expect(await reader.readRun("acme/menu/MEN-1/1")).toEqual(before);
    expect((await reader.readRunRecord(otherBoard.id))?.outcome).toBeUndefined();
  });

  const STALE_CLAIM =
    'No agent is working on this card (dispatcher restart or failed update). Work may exist on the branch. Move the card back to "Ready" to dispatch it again.';

  it("links the stale-claim comment to the card's latest run, and closes nothing more", async () => {
    const dir = recordsDir();
    const previous = await diedRunning(dir, [card("1")]);
    previous.runner.runFor("1").crash(new Error("out of memory"));
    await previous.dispatcher.idle();
    await previous.board.moveCard(cardId("1"), "Ready");
    await previous.dispatcher.tick();
    const { board, reader, dispatcher } = setup([card("1", { state: "In Progress" })], config(), {
      records: dir,
      dashboardUrl: "http://localhost:4300",
    });
    await dispatcher.takeBoard();
    const swept = await reader.readRun("acme/menu/MEN-1/2");

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toBe(`${STALE_CLAIM}\n\n[Open the run](http://localhost:4300/runs/acme/menu/MEN-1/2)`);
    expect(await reader.readRun("acme/menu/MEN-1/2")).toEqual(swept);
    expect((await reader.listRuns()).map((run) => run.outcome)).toEqual(["interrupted", "failed"]);
  });

  it("posts the stale-claim comment without a link when DASHBOARD_URL is not set or the card has no recorded run", async () => {
    const dir = recordsDir();
    await diedRunning(dir, [card("1")]);
    const withoutUrl = setup([card("1", { state: "In Progress" })], config(), { records: dir });
    const withoutRun = setup([card("2", { state: "In Progress" })], config(), { dashboardUrl: "http://localhost:4300" });
    await withoutUrl.dispatcher.takeBoard();

    await withoutUrl.dispatcher.tick();
    await withoutRun.dispatcher.tick();

    expect(withoutUrl.board.comments.at(-1)?.markdown).toBe(STALE_CLAIM);
    expect(withoutRun.board.comments.at(-1)?.markdown).toBe(STALE_CLAIM);
  });
});

/** A publishing repository: it opens pull requests and holds integration branches. */
function publishing() {
  return { publisher: new FakePublisher(), integration: new FakeIntegration() };
}

/** Spec MEN-9 in `state`, delegated and under autopilot, and its sub-cards as given. */
function specWith(state: string, ...subCards: StoredCard[]): StoredCard[] {
  return [card("9", { state, hasSubCards: true, labels: ["agent", "autopilot"] }), ...subCards];
}

/** Spec MEN-9 in `state`, delegated without autopilot: its sub-cards go up as their own pull requests. */
function specWithoutAutopilot(state: string, ...subCards: StoredCard[]): StoredCard[] {
  return [card("9", { state, hasSubCards: true }), ...subCards];
}

function subCard(id: string, overrides: Partial<StoredCard> = {}): StoredCard {
  return card(id, { parent: { id: cardId("9"), key: "MEN-9" as CardKey, state: "Backlog" }, ...overrides });
}

describe("Sub-card on its spec's integration branch", () => {
  it("moves the spec to its claim state when a sub-card is claimed, without ownership markers", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup([], config(), {
      board: new ClaimBoard(STATES, LABELS, specWith("Backlog", subCard("1"))),
      publisher,
      integration,
    });

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(board.claims.map((claim) => claim.cardId)).toEqual(["1"]);
    expect(board.comments.filter((comment) => comment.cardId === "9").map((comment) => comment.markdown)).toEqual([
      "**Spec started:** `MEN-9` -> `In Progress`\nThis card has sub-cards and is never built as a unit; its sub-cards carry the work.",
    ]);
    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1"]);
  });

  it("claims a Ready spec once in a tick that also claims one of its sub-cards, whichever the board lists first", async () => {
    const spec = card("9", { hasSubCards: true, labels: ["agent", "autopilot"] });
    const readySubCard = subCard("1", { parent: { id: cardId("9"), key: "MEN-9" as CardKey, state: "Ready" } });
    for (const listed of [[spec, readySubCard], [readySubCard, spec]]) {
      const { board, runner, dispatcher } = setup(listed, config(), publishing());

      await dispatcher.tick();

      expect(board.card(cardId("9")).state).toBe("In Progress");
      expect(board.comments.filter((comment) => comment.cardId === "9")).toHaveLength(1);
      expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1"]);
    }
  });

  it("leaves a spec already in its claim state where it is", async () => {
    const { publisher, integration } = publishing();
    const { board, dispatcher } = setup(specWith("In Progress", subCard("1", { parent: { id: cardId("9"), key: "MEN-9" as CardKey, state: "In Progress" } })), config(), {
      publisher,
      integration,
    });
    const move = vi.spyOn(board, "moveCard");

    await dispatcher.tick();

    expect(move.mock.calls.map(([id]) => id)).toEqual(["1"]);
    expect(board.comments.filter((comment) => comment.cardId === "9")).toEqual([]);
  });

  it("forks a sub-card's branch from its spec's integration branch, ensured and fetched first", async () => {
    const { publisher, integration } = publishing();
    const { base, runner, reader, dispatcher } = setup(specWith("Backlog", subCard("1", { key: "MEN-12" as CardKey })), config(), { publisher, integration });

    await dispatcher.tick();

    expect(runner.runFor("1").job).toMatchObject({
      branch: "agent/men-12",
      base: "origin/agent/men-9",
      promptArgs: { BASE_BRANCH: "origin/agent/men-9" },
    });
    expect(runner.runFor("1").refreshesBefore).toBe(1);
    expect(base.refreshes).toBe(1);
    expect(integration.calls).toEqual(["ensure agent/men-9", "refresh agent/men-9"]);
    expect((await reader.readRun("acme/menu/MEN-12/1"))?.run.branch).toBe("agent/men-12");
  });

  it("lands a done sub-card on the integration branch and moves it to Done, naming the branch and the commits, without a pull request", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [{ status: "landed", commits: ["aaaaaaaaa111", "bbbbbbbbb222"] }];

    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    await dispatcher.idle();

    expect(integration.calls.at(-1)).toBe("land agent/men-1 on agent/men-9");
    expect(publisher.calls).toEqual([]);
    expect(board.card(cardId("1")).state).toBe("Done");
    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(board.comments.at(-1)).toEqual({
      cardId: "1",
      author: "builder",
      markdown: [
        "**Status:** done",
        "**Branch:** `agent/men-1`",
        "**Integrated into:** `agent/men-9`",
        "**Commits:** `aaaaaaaaa`, `bbbbbbbbb`",
        "",
        "Added the endpoint.",
      ].join("\n"),
    });
    expect((await reader.readRun("acme/menu/MEN-1/1"))?.run).toMatchObject({ outcome: "done", commits: ["aaaaaaaaa111", "bbbbbbbbb222"] });
  });

  it("starts the next sub-card once the one blocking it landed, on the integration branch fetched after the landing", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(
      specWith("Backlog", subCard("1"), subCard("2", { blockedBy: [{ key: "MEN-1" as CardKey, state: "Ready" }] })),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();
    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1"]);

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    board.add({ ...board.card(cardId("2")), blockedBy: [{ key: "MEN-1" as CardKey, state: board.card(cardId("1")).state }] });
    await dispatcher.tick();

    expect(runner.runFor("2").job.base).toBe("origin/agent/men-9");
    expect(integration.calls.slice(integration.calls.indexOf("land agent/men-1 on agent/men-9"))).toEqual([
      "land agent/men-1 on agent/men-9",
      "ensure agent/men-9",
      "refresh agent/men-9",
    ]);
  });

  it("starts an integrator on a conflicting sub-card, in the same slot and without moving it, then lands again after its done", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }, { status: "landed", commits: ["aaaaaaaaa111"] }];

    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    // The conflict does not move the card: it stays in progress while its integrator runs, in the same slot.
    await vi.waitFor(() => expect(runner.runs).toHaveLength(2));
    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(runner.runs[1]!.job.rule.role).toBe("integrator");
    expect(runner.runs[1]!.job.branch).toBe("agent/men-1");
    expect(runner.runs[1]!.job.base).toBe("origin/agent/men-9");
    expect(runner.runs[1]!.job.promptArgs).toEqual({ INTEGRATION_BRANCH: "agent/men-9" });
    expect(integration.calls).toEqual(["ensure agent/men-9", "refresh agent/men-9", "land agent/men-1 on agent/men-9"]);

    runner.runs[1]!.finish({ status: "done", summary: "Resolved the conflict.", branch: "agent/men-1", commits: [] });
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Done");
    expect(board.card(cardId("9")).state).toBe("In Progress");
    // The host lands again after the integrator: two landings of the sub-card's branch in all.
    expect(integration.calls.filter((call) => call === "land agent/men-1 on agent/men-9")).toHaveLength(2);
    expect((await reader.readRun("acme/menu/MEN-1/2"))?.run).toMatchObject({ outcome: "done", role: "integrator" });
  });

  it("keeps the conflicting sub-card's slot while its integrator runs, so another card still waits", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1"), subCard("2")), config({ maxConcurrent: 1 }), { publisher, integration });
    await dispatcher.tick();
    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1"]);
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }, { status: "landed", commits: ["aaaaaaaaa111"] }];

    runner.runFor("1").finish(outcome("done"));
    await vi.waitFor(() => expect(runner.runs).toHaveLength(2));
    // The card in conflict still holds the only slot: no new slot was taken by its integrator.
    expect(board.card(cardId("2")).state).toBe("Ready");
    runner.runs[1]!.finish({ status: "done", summary: "Resolved.", branch: "agent/men-1", commits: [] });
    await dispatcher.idle();
    expect(board.card(cardId("1")).state).toBe("Done");
  });

  it("moves a sub-card to Blocked when the integration keeps conflicting after three integrator runs", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = Array.from({ length: 4 }, () => ({ status: "conflict" as const, files: ["src/orders.ts"] }));

    runner.runFor("1").finish(outcome("done"));
    for (let i = 1; i <= 3; i++) {
      await vi.waitFor(() => expect(runner.runs).toHaveLength(i + 1));
      runner.runs[i]!.finish({ status: "done", summary: "Resolved.", branch: "agent/men-1", commits: [] });
    }
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(runner.runs.map((run) => run.job.rule.role)).toEqual(["builder", "integrator", "integrator", "integrator"]);
    expect(board.comments.at(-1)?.markdown).toContain("still conflicts");
  });

  it("moves a sub-card to Blocked when its integrator reports blocked", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }];

    runner.runFor("1").finish(outcome("done"));
    await vi.waitFor(() => expect(runner.runs).toHaveLength(2));
    runner.runs[1]!.finish({ status: "blocked", summary: "Which side of the conflict is canonical?", branch: "agent/men-1", commits: [] });
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toBe("Integration blocked: Which side of the conflict is canonical?");
  });

  it("moves a sub-card to Blocked when its integrator crashes", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }];

    runner.runFor("1").finish(outcome("done"));
    await vi.waitFor(() => expect(runner.runs).toHaveLength(2));
    runner.runs[1]!.crash(new Error("out of memory"));
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toBe("Integrator failed: out of memory");
  });

  it("records an integrator's crash on its run's timeline, like any agent's", async () => {
    const { publisher, integration } = publishing();
    const { runner, reader, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }];

    runner.runFor("1").finish(outcome("done"));
    await vi.waitFor(() => expect(runner.runs).toHaveLength(2));
    runner.runs[1]!.crash(new Error("out of memory"));
    await dispatcher.idle();

    const timeline = (await reader.readRun("acme/menu/MEN-1/2"))?.timeline ?? [];
    expect(timeline).toContainEqual(expect.objectContaining({ source: "dispatcher", kind: "outcome", text: "Integrator failed: out of memory" }));
  });

  it("records an integrator's stop on its run's timeline, like any agent's", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }];

    runner.runFor("1").finish(outcome("done"));
    await vi.waitFor(() => expect(runner.runs).toHaveLength(2));
    await board.moveCard(cardId("1"), "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    const timeline = (await reader.readRun("acme/menu/MEN-1/2"))?.timeline ?? [];
    expect(timeline).toContainEqual(expect.objectContaining({ source: "dispatcher", kind: "cancel", text: 'Agent stopped: card was moved to "Backlog"' }));
  });

  it("records each integrator as its own run of the sub-card, with the integrator role", async () => {
    const { publisher, integration } = publishing();
    const { reader, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }, { status: "landed", commits: ["aaaaaaaaa111"] }];

    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    await vi.waitFor(() => expect(runner.runs).toHaveLength(2));
    runner.runs[1]!.finish({ status: "done", summary: "Resolved.", branch: "agent/men-1", commits: [] });
    await dispatcher.idle();

    const runs = (await reader.listRuns()).sort((a, b) => a.n - b.n);
    expect(runs.map((run) => run.n)).toEqual([1, 2]);
    expect(runs.map((run) => run.role)).toEqual(["builder", "integrator"]);
  });

  it("moves a sub-card whose landing fails to Blocked with the reason, and leaves the spec in progress", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    integration.landings = [new Error("fatal: unable to access the remote: Connection refused")];

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(board.comments.at(-1)?.markdown).toBe(
      "Integration failed: fatal: unable to access the remote: Connection refused. The work is on `agent/men-1`.",
    );
  });

  it("lands nothing for a sub-card its builder reports blocked", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("blocked", "Missing the menu API."));
    await dispatcher.idle();

    expect(integration.calls).not.toContain("land agent/men-1 on agent/men-9");
    expect(board.card(cardId("1")).state).toBe("Blocked");
  });

  it("leaves a sub-card in Ready while its integration branch cannot be ensured, claiming neither it nor its spec", async () => {
    const { publisher, integration } = publishing();
    integration.ensureFailure = new Error("could not reach origin");
    const { board, runner, reader, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
    expect(board.card(cardId("9")).state).toBe("Backlog");
    expect(runner.runs).toHaveLength(0);
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toContainEqual({
      repository: "acme/menu",
      cardKey: "MEN-1",
      title: "Card 1",
      verdict: "waiting",
      reason: "base fetch failing",
    });
  });

  it("still publishes a standalone card's pull request and moves it to In review, never touching an integration branch", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup([card("1")], config(), { publisher, integration });
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(runner.runFor("1").job).toMatchObject({ branch: "agent/men-1", base: "origin/main" });
    expect(integration.calls).toEqual([]);
    expect(publisher.calls).toHaveLength(1);
    expect(board.card(cardId("1")).state).toBe("In Review");
  });

  it("keeps the mode it was claimed with when autopilot is removed from its spec while it runs", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();

    board.add({ ...board.card(cardId("9")), labels: ["agent"] });
    await dispatcher.tick();
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(integration.calls.at(-1)).toBe("land agent/men-1 on agent/men-9");
    expect(publisher.calls).toEqual([]);
    expect(board.card(cardId("1")).state).toBe("Done");
  });

  it("claims a spec once when several of its sub-cards are claimed in the same tick", async () => {
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1"), subCard("2")), config(), publishing());
    const move = vi.spyOn(board, "moveCard");

    await dispatcher.tick();
    
    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1", "2"]);
    expect(move.mock.calls.filter(([id]) => id === "9")).toEqual([["9", "In Progress"]]);
    expect(board.comments.filter((comment) => comment.cardId === "9")).toHaveLength(1);
  });
});

describe("Sub-card without autopilot", () => {
  it("forks from the base, opens its own pull request and moves to In review, never touching the integration branch", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWithoutAutopilot("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(runner.runFor("1").job).toMatchObject({ branch: "agent/men-1", base: "origin/main", promptArgs: { BASE_BRANCH: "origin/main" } });
    runner.runFor("1").finish(outcome("done", "Added the endpoint."));
    await dispatcher.idle();

    expect(integration.calls).toEqual([]);
    expect(publisher.calls.map((call) => call.card.id)).toEqual(["1"]);
    expect(board.card(cardId("1")).state).toBe("In Review");
    expect(board.comments.at(-1)).toEqual({
      cardId: "1",
      author: "builder",
      markdown: [
        "**Status:** done",
        "**Branch:** `agent/men-1`",
        "**Commits:** `012345678`",
        "**Pull request:** https://github.com/Sy1v4in/psst/pull/9",
        "",
        "Added the endpoint.",
      ].join("\n"),
    });
  });

  it("keeps the mode it was claimed with when autopilot is added to its spec while it runs", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWithoutAutopilot("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();

    board.add({ ...board.card(cardId("9")), labels: ["agent", "autopilot"] });
    await dispatcher.tick();
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(integration.calls).toEqual([]);
    expect(publisher.calls.map((call) => call.card.id)).toEqual(["1"]);
    expect(board.card(cardId("1")).state).toBe("In Review");
  });

  it("keeps the sub-cards it blocks ignored as `open blocker` while it is In review, and lets them start once it is Done", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(
      specWithoutAutopilot("In Progress", subCard("1", { state: "In Review" }), subCard("2", { blockedBy: [{ key: "MEN-1" as CardKey, state: "In Review" }] })),
      config(),
      { publisher, integration },
    );

    await dispatcher.tick();

    expect(board.card(cardId("2")).state).toBe("Ready");
    expect(runner.runs).toEqual([]);
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toContainEqual({
      repository: "acme/menu",
      cardKey: "MEN-2",
      title: "Card 2",
      verdict: "ignored",
      reason: "open blocker",
    });

    board.add({ ...board.card(cardId("2")), blockedBy: [{ key: "MEN-1" as CardKey, state: "Done" }] });
    await dispatcher.tick();

    expect(runner.runFor("2").job.base).toBe("origin/main");
  });

  it("is built like a standalone card on a repository that does not publish, while one under autopilot is ignored", async () => {
    const { board, runner, reader, dispatcher } = setup([
      ...specWithoutAutopilot("Backlog", subCard("1")),
      card("8", { state: "In Progress", hasSubCards: true, labels: ["agent", "autopilot"] }),
      card("2", { parent: { id: cardId("8"), key: "MEN-8" as CardKey, state: "In Progress" } }),
    ]);
    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1"]);
    expect(runner.runFor("1").job.base).toBe("origin/main");
    expect(board.card(cardId("2")).state).toBe("Ready");
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toContainEqual({
      repository: "acme/menu",
      cardKey: "MEN-2",
      title: "Card 2",
      verdict: "ignored",
      reason: "publishing disabled",
    });

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(board.card(cardId("1")).state).toBe("In Review");
  });
});

/** Spec MEN-9 in `state`, not delegated yet carrying `autopilot`: the team's own work, invisible to the dispatcher. */
function specNotDelegated(state: string, ...subCards: StoredCard[]): StoredCard[] {
  return [card("9", { state, hasSubCards: true, labels: ["autopilot"] }), ...subCards];
}

describe("A spec that is not delegated", () => {
  it("leaves the spec where it is when a delegated sub-card is claimed, and builds that sub-card without autopilot", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specNotDelegated("Backlog", subCard("1")), config(), { publisher, integration });

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("Backlog");
    expect(board.comments.filter((comment) => comment.cardId === "9")).toEqual([]);
    expect(runner.runFor("1").job).toMatchObject({ branch: "agent/men-1", base: "origin/main" });
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();

    expect(integration.calls).toEqual([]);
    expect(publisher.calls.map((call) => call.card.id)).toEqual(["1"]);
    expect(board.card(cardId("1")).state).toBe("In Review");
    expect(board.card(cardId("9")).state).toBe("Backlog");
  });

  it("never promotes the sub-cards of the spec in its claim state, even with autopilot", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specNotDelegated("In Progress", backlogSubCard("1")), config(), { publisher, integration });

    await dispatcher.tick();
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Backlog");
    expect(runner.runs).toEqual([]);
  });

  it.each([
    { undelivered: true, instead: "closing" },
    { undelivered: false, instead: "a move to Done" },
  ])("never finishes the spec once its sub-cards are all Done (no $instead)", async ({ undelivered }) => {
    const { publisher, integration } = publishing();
    integration.undeliveredWork = undelivered;
    const { board, runner, dispatcher } = setup(specNotDelegated("In Progress", backlogSubCard("1", { state: "Done" })), config(), {
      publisher,
      integration,
    });

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(board.comments).toEqual([]);
    expect(runner.runs).toEqual([]);
    expect(integration.calls).toEqual([]);
    expect(publisher.calls).toEqual([]);
  });

  it("never claims the spec from Ready, even with autopilot", async () => {
    const { publisher, integration } = publishing();
    const { board, reader, dispatcher } = setup(specNotDelegated("Ready", subCard("1", { state: "Backlog" })), config(), { publisher, integration });

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("Ready");
    expect(board.card(cardId("1")).state).toBe("Backlog");
    expect(board.comments).toEqual([]);
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toContainEqual({
      repository: "acme/menu",
      cardKey: "MEN-9",
      title: "Card 9",
      verdict: "ignored",
      reason: "not delegated",
    });
  });
});

/** A finished spec, waiting in its claim state with every sub-card done, and the closing setup it needs. */
function finishedSpec(...subCards: StoredCard[]): StoredCard[] {
  return specWith("In Progress", ...subCards);
}

/** The card's `index`-th run, waiting for it to start: a rejected lease starts a new run on the same card. */
async function nextRunFor(runner: ControlledRunner, cardId: string, index: number): Promise<ControlledRunner["runs"][number]> {
  for (let wait = 0; wait < 200; wait++) {
    const run = runner.runsFor(cardId)[index];
    if (run) return run;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`No run #${index} for card ${cardId}`);
}

/** Finishes the spec's closing reviewer, whose commits land, and returns the closing integrator it hands over to. */
async function reviewed(runner: ControlledRunner, index = 0): Promise<ControlledRunner["runs"][number]> {
  (await nextRunFor(runner, "9", index)).finish({ ...outcome("done", "Reviewed."), branch: "agent/men-9" });
  return nextRunFor(runner, "9", index + 1);
}

/** Spec MEN-9 in its claim state with `labels` (delegated and `autopilot` by default), and its sub-cards as given. */
function autopilotSpec(subCards: StoredCard[], labels = ["agent", "autopilot"]): StoredCard[] {
  return [card("9", { state: "In Progress", hasSubCards: true, labels }), ...subCards];
}

/** A sub-card of the spec in its claim state, waiting in the backlog state unless told otherwise. */
function backlogSubCard(id: string, overrides: Partial<StoredCard> = {}): StoredCard {
  return subCard(id, { state: "Backlog", parent: { id: cardId("9"), key: "MEN-9" as CardKey, state: "In Progress" }, ...overrides });
}

describe("Autopilot", () => {
  it("moves a spec's promotable sub-cards from the backlog state to Ready, then starts them in parallel within the slots", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(
      autopilotSpec([backlogSubCard("1"), backlogSubCard("2"), backlogSubCard("3")]),
      config(),
      { publisher, integration },
    );

    await dispatcher.tick();

    expect(["1", "2", "3"].map((id) => board.card(cardId(id)).state)).toEqual(["Ready", "Ready", "Ready"]);
    expect(runner.runs).toEqual([]);

    await dispatcher.tick();

    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1", "2"]);
    expect(board.card(cardId("3")).state).toBe("Ready");
    expect((await reader.readStatus(BOARD_ID))?.verdicts).toContainEqual({
      repository: "acme/menu",
      cardKey: "MEN-3",
      title: "Card 3",
      verdict: "waiting",
      reason: "no free slot",
    });
  });

  it("promotes the next sub-card on the tick after its blocker is done", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(
      autopilotSpec([backlogSubCard("1"), backlogSubCard("2", { blockedBy: [{ key: "MEN-1" as CardKey, state: "Backlog" }] })]),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();
    expect(board.card(cardId("2")).state).toBe("Backlog");
    await dispatcher.tick();
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    expect(board.card(cardId("1")).state).toBe("Done");
    // The board reports a blocker with its current state.
    board.add({ ...board.card(cardId("2")), blockedBy: [{ key: "MEN-1" as CardKey, state: "Done" }] });

    await dispatcher.tick();
    expect(board.card(cardId("2")).state).toBe("Ready");
    await dispatcher.tick();

    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1", "2"]);
    expect(runner.runFor("2").job.base).toBe("origin/agent/men-9");
  });

  it("never promotes a sub-card outside the backlog state, not delegated, with an open blocker or with sub-cards", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(
      autopilotSpec([
        backlogSubCard("1", { state: "Blocked" }),
        backlogSubCard("2", { state: "In Review" }),
        backlogSubCard("3", { state: "Done" }),
        backlogSubCard("4", { labels: [] }),
        backlogSubCard("5", { blockedBy: [{ key: "MEN-1" as CardKey, state: "Blocked" }] }),
        backlogSubCard("6", { hasSubCards: true }),
      ]),
      config(),
      { publisher, integration },
    );

    await dispatcher.tick();
    await dispatcher.tick();

    expect(["1", "2", "3", "4", "5", "6"].map((id) => board.card(cardId(id)).state)).toEqual([
      "Blocked",
      "In Review",
      "Done",
      "Backlog",
      "Backlog",
      "Backlog",
    ]);
    expect(runner.runs).toEqual([]);
  });

  it("stops promoting once the label is removed, while the running sub-card finishes and lands", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(
      autopilotSpec([backlogSubCard("1"), backlogSubCard("2", { blockedBy: [{ key: "MEN-1" as CardKey, state: "Backlog" }] })]),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();
    await dispatcher.tick();
    board.add({ ...board.card(cardId("9")), labels: ["agent"] });

    await dispatcher.tick();
    expect(runner.runFor("1").signal.aborted).toBe(false);
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    board.add({ ...board.card(cardId("2")), blockedBy: [{ key: "MEN-1" as CardKey, state: "Done" }] });
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Done");
    expect(board.card(cardId("2")).state).toBe("Backlog");
    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1"]);
  });

  it("starts promoting once the label is added to a spec already in its claim state", async () => {
    const { publisher, integration } = publishing();
    const { board, dispatcher } = setup(
      autopilotSpec([backlogSubCard("1")], ["agent"]),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();
    expect(board.card(cardId("1")).state).toBe("Backlog");

    board.add({ ...board.card(cardId("9")), labels: ["agent", "autopilot"] });
    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
  });

  it("promotes on the label named by the board's configuration", async () => {
    const { publisher, integration } = publishing();
    const { board, dispatcher } = setup([], config(), {
      board: new InMemoryBoard(STATES, { ...LABELS, autopilot: "chain" }, autopilotSpec([backlogSubCard("1")], ["agent", "chain"])),
      publisher,
      integration,
    });

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Ready");
  });
});

describe("Closing a finished spec", () => {
  it("starts a reviewer run on the spec's integration branch first, recorded as a run of the spec", async () => {
    const { publisher, integration } = publishing();
    const { base, runner, reader, dispatcher } = setup(
      finishedSpec(subCard("1", { state: "Done" }), subCard("2", { state: "Done" })),
      config(),
      { publisher, integration },
    );

    await dispatcher.tick();

    const run = runner.runFor("9");
    expect(run.job.rule.role).toBe("reviewer");
    expect(run.job.rule.promptFile).toMatch(/prompts\/reviewer\.md$/);
    expect(run.job).toMatchObject({ branch: "agent/men-9", base: "origin/agent/men-9", promptArgs: { BASE_BRANCH: "origin/main" } });
    // Closing starts only for undelivered work, and the reviewer from the fetched tip, never from what a previous
    // closing left on the host's copy of the branch.
    expect(integration.calls).toEqual(["undelivered agent/men-9", "refresh agent/men-9", "reset agent/men-9"]);
    expect(base.refreshes).toBe(1);
    const { run: record, timeline } = (await reader.readRun("acme/menu/MEN-9/1")) ?? { run: undefined, timeline: [] };
    expect(record).toMatchObject({ role: "reviewer", branch: "agent/men-9" });
    expect(record?.outcome).toBeUndefined();
    expect(timeline.map((event) => event.text)).toContain("Closing the spec: reviewing its whole diff against origin/main");
  });

  it("starts the closing integrator only after the reviewer's commits are landed, as the spec's next run", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();
    integration.calls.length = 0;

    runner.runFor("9").finish({ ...outcome("done", "Fixed two findings."), branch: "agent/men-9" });
    const integrator = await nextRunFor(runner, "9", 1);

    expect(integrator.job.rule.role).toBe("integrator");
    expect(integrator.job.rule.promptFile).toMatch(/prompts\/integrator\.md$/);
    expect(integrator.job).toMatchObject({ branch: "agent/men-9", base: "origin/agent/men-9", promptArgs: { BASE_BRANCH: "origin/main" } });
    expect(integration.calls.slice(0, 3)).toEqual(["land agent/men-9 on agent/men-9", "refresh agent/men-9", "reset agent/men-9"]);
    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(board.comments.at(-1)?.markdown).toContain("**Integrated into:** `agent/men-9`");
    expect(board.comments.at(-1)?.markdown).toContain("Fixed two findings.");
    const review = await reader.readRun("acme/menu/MEN-9/1");
    expect(review?.run).toMatchObject({ role: "reviewer", outcome: "done", commits: ["fedcba9876543210"] });
    expect(review?.timeline.map((event) => event.text)).toContain("Landed 1 commit(s) on agent/men-9");
    const closing = await reader.readRun("acme/menu/MEN-9/2");
    expect(closing?.run).toMatchObject({ role: "integrator", branch: "agent/men-9" });
    expect(closing?.run.outcome).toBeUndefined();
    expect(closing?.timeline.map((event) => event.text)).toContain("Closing the spec: integrating the branch onto origin/main");
  });

  it("moves the spec to Blocked when the reviewer reports blocked, and restarts closing from the reviewer from Ready", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(
      finishedSpec(subCard("1", { state: "Done" })).map((c) => (c.id === "9" ? { ...c, labels: ["agent", "autopilot"] } : c)),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();
    integration.calls.length = 0;

    runner.runFor("9").finish({ ...outcome("blocked", "The spec contradicts itself on refunds."), branch: "agent/men-9" });
    await dispatcher.idle();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("The spec contradicts itself on refunds.");
    expect(integration.calls).toEqual([]);
    expect(publisher.calls).toEqual([]);

    await board.moveCard(cardId("9"), "Ready");
    await dispatcher.tick(); // claims the spec back to In Progress
    await dispatcher.tick(); // reconciles it: every sub-card is done, so closing restarts

    expect(runner.runsFor("9").map((run) => run.job.rule.role)).toEqual(["reviewer", "reviewer"]);
  });

  it("moves the spec to Blocked when the reviewer crashes, without starting the integrator", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    runner.runFor("9").crash(new Error("sandbox exploded"));
    await dispatcher.idle();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Closing reviewer failed: sandbox exploded");
    expect(runner.runsFor("9")).toHaveLength(1);
    expect((await reader.readRun("acme/menu/MEN-9/1"))?.run).toMatchObject({ role: "reviewer", outcome: "failed" });
  });

  it("hands a conflicting landing of the reviewer's commits to an integrator, then closes", async () => {
    const { publisher, integration } = publishing();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }, { status: "landed", commits: ["aaaaaaaaa111"] }];
    const { board, runner, reader, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    runner.runFor("9").finish({ ...outcome("done"), branch: "agent/men-9" });
    const resolving = await nextRunFor(runner, "9", 1);
    expect(resolving.job.rule.promptFile).toMatch(/prompts\/integrator-sub-card\.md$/);
    expect(board.card(cardId("9")).state).toBe("In Progress");
    resolving.finish({ ...outcome("done", "Resolved."), branch: "agent/men-9" });
    (await nextRunFor(runner, "9", 2)).finish(outcome("done"));
    await dispatcher.idle();

    expect(integration.calls.filter((call) => call.startsWith("land"))).toEqual(["land agent/men-9 on agent/men-9", "land agent/men-9 on agent/men-9"]);
    expect(board.card(cardId("9")).state).toBe("In Review");
    const runs = (await reader.listRuns()).filter((run) => run.cardKey === "MEN-9").sort((a, b) => a.n - b.n);
    expect(runs.map((run) => run.role)).toEqual(["reviewer", "integrator", "integrator"]);
  });

  it("moves the spec to Blocked when landing the reviewer's commits fails, without starting the integrator", async () => {
    const { publisher, integration } = publishing();
    integration.landings = [new Error("fatal: unable to access the remote: Connection refused")];
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    runner.runFor("9").finish({ ...outcome("done"), branch: "agent/men-9" });
    await dispatcher.idle();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Integration failed: fatal: unable to access the remote");
    expect(runner.runsFor("9")).toHaveLength(1);
    expect(publisher.calls).toEqual([]);
  });

  it("moves the spec to Blocked when the host's copy of the integration branch cannot be reset to its fetched tip", async () => {
    const { publisher, integration } = publishing();
    integration.resetFailure = new Error("fatal: cannot force update the branch 'agent/men-9' used by worktree");
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });

    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runsFor("9")).toEqual([]);
    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Closing reviewer failed: fatal: cannot force update the branch");
  });

  it("waits for a free slot before starting the closing run", async () => {
    const { publisher, integration } = publishing();
    // One slot, taken by a standalone card: the finished spec waits until it frees.
    const { runner, dispatcher } = setup([card("1"), ...finishedSpec(subCard("2", { state: "Done" }))], config({ maxConcurrent: 1 }), {
      publisher,
      integration,
    });

    await dispatcher.tick();
    expect(runner.runs.some((run) => run.job.card.id === "9")).toBe(false);

    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    await dispatcher.tick();

    expect(runner.runFor("9").job.rule.role).toBe("reviewer");
  });

  it("pushes the branch with a lease and opens the spec's pull request, moving it to In Review with the link", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    (await reviewed(runner)).finish(outcome("done", "Rebased and green."));
    await dispatcher.idle();

    expect(integration.calls).toContain("close agent/men-9");
    expect(publisher.calls.map((call) => call.card.id)).toEqual(["9"]);
    expect(board.card(cardId("9")).state).toBe("In Review");
    expect(board.comments.at(-1)?.markdown).toContain("https://github.com/Sy1v4in/psst/pull/9");
    expect(board.comments.at(-1)?.markdown).toContain("Rebased and green.");
  });

  it("restarts the closing integrator from the new tip when the lease is rejected, within a bound", async () => {
    const { publisher, integration } = publishing();
    integration.closings = [{ status: "lease-rejected" }, { status: "pushed" }];
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    (await reviewed(runner)).finish(outcome("done"));
    (await nextRunFor(runner, "9", 2)).finish(outcome("done"));
    await dispatcher.idle();

    expect(runner.runsFor("9").map((run) => run.job.rule.role)).toEqual(["reviewer", "integrator", "integrator"]);
    expect(board.card(cardId("9")).state).toBe("In Review");
    expect(publisher.calls).toHaveLength(1);
  });

  it("stops a closing integrator restarted after a rejected lease when the spec leaves its claim state", async () => {
    const { publisher, integration } = publishing();
    integration.closings = [{ status: "lease-rejected" }];
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();
    (await reviewed(runner)).finish(outcome("done"));
    const restarted = await nextRunFor(runner, "9", 2);

    await board.moveCard(cardId("9"), "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(restarted.signal.aborted).toBe(true);
    expect(board.card(cardId("9")).state).toBe("Backlog");
  });

  it("moves the spec to Blocked when the closing integrator crashes", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    (await reviewed(runner)).crash(new Error("sandbox exploded"));
    await dispatcher.idle();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Closing integrator failed: sandbox exploded");
  });

  it("moves the spec to Blocked when the closing integrator reports blocked, and restarts closing from Ready", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(
      finishedSpec(subCard("1", { state: "Done" })).map((c) => (c.id === "9" ? { ...c, labels: ["agent", "autopilot"] } : c)),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();

    (await reviewed(runner)).finish(outcome("blocked", "Checks fail."));
    await dispatcher.idle();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Checks fail.");

    await board.moveCard(cardId("9"), "Ready");
    await dispatcher.tick(); // claims the spec back to In Progress
    await dispatcher.tick(); // reconciles it: every sub-card is done, so closing restarts from the reviewer

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(runner.runsFor("9").map((run) => run.job.rule.role)).toEqual(["reviewer", "integrator", "reviewer"]);
  });

  it("moves the spec to Blocked when the closing push fails, keeping the integrator's work", async () => {
    const { publisher, integration } = publishing();
    integration.closings = [new Error("fatal: unable to access the remote: Connection refused")];
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    (await reviewed(runner)).finish(outcome("done"));
    await dispatcher.idle();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Closing push failed");
  });

  it("moves the spec to Blocked when publishing the pull request fails", async () => {
    const { publisher, integration } = publishing();
    publisher.failWith = new Error("graphql: rate limited");
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    (await reviewed(runner)).finish(outcome("done"));
    await dispatcher.idle();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Publishing failed");
  });

  it("moves a spec whose latest closing run was interrupted to Blocked as a stale claim", async () => {
    const { publisher, integration } = publishing();
    const dir = recordsDir();
    const writer = new RecordsWriter({ dir });
    const { board, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration, writer });
    // A previous dispatcher died mid-close, leaving an open closing run that the startup sweep closed as interrupted.
    await writer.openRun({
      repository: "acme/menu" as Repository,
      cardKey: "MEN-9" as CardKey,
      cardTitle: "Card 9",
      boardId: BOARD_ID,
      role: "integrator",
      harness: "claude",
      model: "sonnet",
      target: "local",
      branch: "agent/men-9",
    });
    await writer.closeOpenRuns(BOARD_ID);

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("Blocked");
    expect(board.comments.at(-1)?.markdown).toContain("Move the card back to \"Ready\"");
  });

  it("restarts closing from the reviewer when a spec blocked by an interrupted closing run is moved back to Ready", async () => {
    const { publisher, integration } = publishing();
    const dir = recordsDir();
    const writer = new RecordsWriter({ dir });
    const { board, runner, dispatcher } = setup(
      finishedSpec(subCard("1", { state: "Done" })).map((c) => (c.id === "9" ? { ...c, labels: ["agent", "autopilot"] } : c)),
      config(),
      { publisher, integration, writer },
    );
    await writer.openRun({
      repository: "acme/menu" as Repository,
      cardKey: "MEN-9" as CardKey,
      cardTitle: "Card 9",
      boardId: BOARD_ID,
      role: "integrator",
      harness: "claude",
      model: "sonnet",
      target: "local",
      branch: "agent/men-9",
    });
    await writer.closeOpenRuns(BOARD_ID);
    await dispatcher.tick();
    expect(board.card(cardId("9")).state).toBe("Blocked");

    await board.moveCard(cardId("9"), "Ready");
    await dispatcher.tick(); // claims the spec back to In Progress
    await dispatcher.tick(); // reconciles it: the interrupted run predates the human's move, so closing restarts

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(runner.runsFor("9").map((run) => run.job.rule.role)).toEqual(["reviewer"]);
  });
});

describe("A finished spec ends by what it has left to deliver", () => {
  const SPEC_DONE =
    "**Spec done:** `MEN-9` -> `Done`\nEvery sub-card is done and nothing is left to deliver: its sub-cards were delivered through their own pull requests.";

  it("moves a spec whose sub-cards were all built without autopilot to Done with a comment, starting no closing run", async () => {
    const { publisher, integration } = publishing();
    integration.undeliveredWork = false;
    const { board, runner, reader, dispatcher } = setup(
      specWithoutAutopilot("In Progress", subCard("1", { state: "Done" }), subCard("2", { state: "Done" })),
      config(),
      { publisher, integration },
    );

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("Done");
    expect(board.comments.map((comment) => comment.markdown)).toEqual([SPEC_DONE]);
    expect(integration.calls).toEqual(["undelivered agent/men-9"]);
    expect(runner.runs).toEqual([]);
    expect(publisher.calls).toEqual([]);
    expect(await reader.listRuns()).toEqual([]);
  });

  it("waits while any of its sub-cards is not Done", async () => {
    const { publisher, integration } = publishing();
    integration.undeliveredWork = false;
    const { board, dispatcher } = setup(
      specWithoutAutopilot("In Progress", subCard("1", { state: "Done" }), subCard("2", { state: "In Review" })),
      config(),
      { publisher, integration },
    );

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(integration.calls).toEqual([]);
  });

  it("leaves a spec the board reads no sub-card for in its claim state", async () => {
    const { publisher, integration } = publishing();
    integration.undeliveredWork = false;
    const { board, runner, dispatcher } = setup(specWithoutAutopilot("In Progress"), config(), { publisher, integration });

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("In Progress");
    expect(board.comments).toEqual([]);
    expect(runner.runs).toEqual([]);
  });

  it("fetches the base once in a tick that both weighs a finished spec and starts a card", async () => {
    const { publisher, integration } = publishing();
    integration.undeliveredWork = false;
    const { base, runner, dispatcher } = setup(
      [...specWithoutAutopilot("In Progress", subCard("1", { state: "Done" })), card("2")],
      config(),
      { publisher, integration },
    );

    await dispatcher.tick();

    expect(base.refreshes).toBe(1);
    expect(runner.runFor("2").refreshesBefore).toBe(1);
  });

  it("moves a spec to Done even when no slot is free", async () => {
    const { publisher, integration } = publishing();
    integration.undeliveredWork = false;
    const { board, runner, dispatcher } = setup(
      [card("1"), ...specWithoutAutopilot("In Progress", subCard("2", { state: "Done" }))],
      config({ maxConcurrent: 1 }),
      { publisher, integration },
    );

    await dispatcher.tick();

    expect(runner.runs.map((run) => run.job.card.id)).toEqual(["1"]);
    expect(board.card(cardId("9")).state).toBe("Done");
  });

  it("closes a spec that mixed both modes into its single pull request while its integration branch holds work main does not", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(
      specWithoutAutopilot("In Progress", subCard("1", { state: "Done" }), subCard("2", { state: "Done" })),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();

    expect(runner.runFor("9").job.rule.role).toBe("reviewer");
    (await reviewed(runner)).finish(outcome("done", "Rebased and green."));
    await dispatcher.idle();

    expect(publisher.calls.map((call) => call.card.id)).toEqual(["9"]);
    expect(board.card(cardId("9")).state).toBe("In Review");
  });

  it("moves a spec whose sub-cards are all Done to Done on a repository that does not publish", async () => {
    const { board, runner, dispatcher } = setup(specWithoutAutopilot("In Progress", subCard("1", { state: "Done" })));

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("Done");
    expect(board.comments.map((comment) => comment.markdown)).toEqual([SPEC_DONE]);
    expect(runner.runs).toEqual([]);
  });

  it("moves a spec to Done even when its latest closing run was interrupted, since no closing would start", async () => {
    const { publisher, integration } = publishing();
    integration.undeliveredWork = false;
    const dir = recordsDir();
    const writer = new RecordsWriter({ dir });
    const { board, dispatcher } = setup(specWithoutAutopilot("In Progress", subCard("1", { state: "Done" })), config(), {
      publisher,
      integration,
      writer,
    });
    await writer.openRun({
      repository: "acme/menu" as Repository,
      cardKey: "MEN-9" as CardKey,
      cardTitle: "Card 9",
      boardId: BOARD_ID,
      role: "integrator",
      harness: "claude",
      model: "sonnet",
      target: "local",
      branch: "agent/men-9",
    });
    await writer.closeOpenRuns(BOARD_ID);

    await dispatcher.tick();

    expect(board.card(cardId("9")).state).toBe("Done");
  });
});

describe("Stopping a spec", () => {
  it("stops a sub-card's builder when its spec leaves its claim state, then turns the sub-card into a stale claim", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();
    expect(board.card(cardId("9")).state).toBe("In Progress");

    await board.moveCard(cardId("9"), "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.card(cardId("1")).state).toBe("In Progress");
    expect(board.comments.at(-1)).toMatchObject({ cardId: "1", markdown: 'Agent stopped: spec `MEN-9` was moved to "Backlog".' });

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.comments.at(-1)).toMatchObject({ cardId: "1", markdown: expect.stringContaining("No agent is working on this card") });
  });

  it("stops a sub-card's builder when its spec in its claim state is no longer delegated", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();

    board.add({ ...board.card(cardId("9")), labels: [] });
    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.comments.at(-1)).toMatchObject({
      cardId: "1",
      markdown: 'Agent stopped: spec `MEN-9` in "In Progress" is no longer delegated to agents.',
    });
    await dispatcher.tick();
    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.card(cardId("9")).state).toBe("In Progress");
  });

  it("stops every running sub-card of the spec, integrators too, and leaves its done sub-cards and integration branch alone", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(
      specWith("Backlog", subCard("1"), subCard("2"), subCard("3", { state: "Done" })),
      config(),
      { publisher, integration },
    );
    await dispatcher.tick();
    integration.landings = [{ status: "conflict", files: ["src/orders.ts"] }];
    runner.runFor("1").finish(outcome("done"));
    const integrator = await nextRunFor(runner, "1", 1);
    expect(integrator.job.rule.role).toBe("integrator");
    integration.calls.length = 0;

    // Moved to a watched state, where the board would dispatch it again: the comment still names where it went.
    await board.moveCard(cardId("9"), "Ready");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(integrator.signal.aborted).toBe(true);
    expect(runner.runFor("2").signal.aborted).toBe(true);
    const stops = board.comments.filter((comment) => comment.markdown.startsWith("Agent stopped"));
    expect(stops.map(({ cardId, author, markdown }) => ({ cardId, author, markdown }))).toEqual([
      { cardId: "1", author: "integrator", markdown: 'Agent stopped: spec `MEN-9` was moved to "Ready".' },
      { cardId: "2", author: "builder", markdown: 'Agent stopped: spec `MEN-9` was moved to "Ready".' },
    ]);
    expect((await reader.readRun("acme/menu/MEN-1/2"))?.run).toMatchObject({ role: "integrator", outcome: "stopped" });
    expect((await reader.readRun("acme/menu/MEN-2/1"))?.run.outcome).toBe("stopped");

    await dispatcher.tick();

    expect(board.card(cardId("1")).state).toBe("Blocked");
    expect(board.card(cardId("2")).state).toBe("Blocked");
    expect(board.card(cardId("3")).state).toBe("Done");
    // Nothing lands on the integration branch, and it is never pushed.
    expect(integration.calls.filter((call) => call.startsWith("land") || call.startsWith("close"))).toEqual([]);
  });

  it("stops a closing run when its spec leaves its claim state, naming the spec, and leaves the spec where it went", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, reader, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();
    const closingIntegrator = await reviewed(runner);

    await board.moveCard(cardId("9"), "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(closingIntegrator.signal.aborted).toBe(true);
    expect(board.card(cardId("9")).state).toBe("Backlog");
    expect(board.comments.at(-1)).toMatchObject({ cardId: "9", markdown: 'Agent stopped: spec `MEN-9` was moved to "Backlog".' });
    expect((await reader.readRun("acme/menu/MEN-9/2"))?.run).toMatchObject({ role: "integrator", outcome: "stopped" });
    expect(integration.calls).not.toContain("close agent/men-9");
    expect(publisher.calls).toEqual([]);
  });

  it("stops a closing run when its spec is no longer delegated", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(finishedSpec(subCard("1", { state: "Done" })), config(), { publisher, integration });
    await dispatcher.tick();

    board.add({ ...board.card(cardId("9")), labels: [] });
    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runFor("9").signal.aborted).toBe(true);
    expect(board.comments.at(-1)).toMatchObject({
      cardId: "9",
      markdown: 'Agent stopped: spec `MEN-9` in "In Progress" is no longer delegated to agents.',
    });
  });

  it("never stops a sub-card's agent when its spec is delegated only after the sub-card's claim, then leaves the claim state", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specNotDelegated("In Progress", backlogSubCard("1", { state: "Ready" })), config(), {
      publisher,
      integration,
    });
    await dispatcher.tick();

    board.add({ ...board.card(cardId("9")), labels: ["agent", "autopilot"] });
    await dispatcher.tick();
    await board.moveCard(cardId("9"), "Backlog");
    await dispatcher.tick();

    expect(runner.runFor("1").signal.aborted).toBe(false);
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    expect(integration.calls).toEqual([]);
    expect(publisher.calls.map((call) => call.card.id)).toEqual(["1"]);
    expect(board.card(cardId("1")).state).toBe("In Review");
  });

  it("never stops a sub-card's agent when its spec that is not delegated leaves the claim state", async () => {
    const { publisher, integration } = publishing();
    const { board, runner, dispatcher } = setup(specNotDelegated("In Progress", backlogSubCard("1", { state: "Ready" })), config(), {
      publisher,
      integration,
    });
    await dispatcher.tick();
    await dispatcher.tick();

    await board.moveCard(cardId("9"), "Backlog");
    await dispatcher.tick();

    expect(runner.runFor("1").signal.aborted).toBe(false);
    runner.runFor("1").finish(outcome("done"));
    await dispatcher.idle();
    expect(board.card(cardId("1")).state).toBe("In Review");
    expect(board.card(cardId("9")).state).toBe("Backlog");
  });

  it("keeps a sub-card's agent running while its spec stays in its claim state", async () => {
    const { publisher, integration } = publishing();
    const { runner, dispatcher } = setup(specWith("Backlog", subCard("1")), config(), { publisher, integration });
    await dispatcher.tick();

    await dispatcher.tick();
    await dispatcher.tick();

    expect(runner.runFor("1").signal.aborted).toBe(false);
  });
});
