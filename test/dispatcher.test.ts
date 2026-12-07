import { describe, expect, it, vi } from "vitest";
import type { Card } from "../src/board.ts";
import { InMemoryBoard } from "../src/boards/memory.ts";
import { type AgentJob, type AgentOutcome, type AgentRunner, Dispatcher } from "../src/dispatcher.ts";
import type { DispatcherConfig, Rule } from "../src/rules.ts";

const STATES = ["Backlog", "Ready", "In Progress", "In Review", "Reviewing", "Blocked", "Done"];

const builder: Rule = {
  role: "builder",
  trigger: "Ready",
  claim: "In Progress",
  success: "In Review",
  failure: "Blocked",
  promptFile: "builder.md",
  model: "sonnet",
};

const reviewer: Rule = {
  role: "reviewer",
  trigger: "In Review",
  claim: "Reviewing",
  success: "Done",
  failure: "Blocked",
  promptFile: "reviewer.md",
  model: "sonnet",
};

const silent = { info() {}, warn() {}, error() {} };

function card(id: string, overrides: Partial<Card> = {}): Card {
  return { id, key: `MEN-${id}`, title: `Card ${id}`, description: "", state: "Ready", labels: ["agent"], ...overrides };
}

function config(overrides: Partial<DispatcherConfig> = {}): DispatcherConfig {
  return { rules: [builder], label: "agent", cloudLabel: "agent:cloud", maxConcurrent: 2, ...overrides };
}

function outcome(status: AgentOutcome["status"], summary = "Did the work."): AgentOutcome {
  return { status, summary, branch: "agent/men-1", commits: ["0123456789abcdef"] };
}

/** An agent runner whose runs stay pending until the test finishes or fails them. */
class ControlledRunner implements AgentRunner {
  readonly runs: { job: AgentJob; signal: AbortSignal; finish(o: AgentOutcome): void; crash(e: Error): void }[] = [];

  run(job: AgentJob, signal: AbortSignal): Promise<AgentOutcome> {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      this.runs.push({ job, signal, finish: resolve, crash: reject });
    });
  }

  runFor(cardId: string) {
    const found = this.runs.find((entry) => entry.job.card.id === cardId);
    if (!found) throw new Error(`No run for card ${cardId}`);
    return found;
  }
}

function setup(cards: Card[], dispatcherConfig = config()) {
  const board = new InMemoryBoard(STATES, cards);
  const runner = new ControlledRunner();
  const dispatcher = new Dispatcher(board, runner, dispatcherConfig, silent);
  return { board, runner, dispatcher };
}

describe("Dispatcher", () => {
  it("claims a labelled card in a trigger state and starts the rule's agent", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);

    await dispatcher.tick();

    expect(board.card("1").state).toBe("In Progress");
    expect(runner.runs).toHaveLength(1);
    expect(runner.runFor("1").job.rule.role).toBe("builder");
  });

  it("ignores cards without the dispatch label", async () => {
    const { board, runner, dispatcher } = setup([card("1", { labels: [] })]);

    await dispatcher.tick();

    expect(board.card("1").state).toBe("Ready");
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
    expect(board.card("3").state).toBe("Ready");

    runner.runFor("1").finish(outcome("done"));
    await vi.waitFor(() => expect(board.card("1").state).toBe("In Review"));
    await dispatcher.tick();

    expect(runner.runs).toHaveLength(3);
    expect(board.card("3").state).toBe("In Progress");
  });

  it("moves a finished card to the success state and posts the agent's report", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("done", "Added the endpoint and its tests."));
    await dispatcher.idle();

    expect(board.card("1").state).toBe("In Review");
    expect(board.comments).toEqual([
      expect.objectContaining({ cardId: "1", author: "builder", markdown: expect.stringContaining("Added the endpoint") }),
    ]);
    expect(board.comments[0]?.markdown).toContain("`agent/men-1`");
    expect(board.comments[0]?.markdown).toContain("`012345678`");
  });

  it("moves a card the agent reports as blocked to the failure state", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").finish(outcome("blocked", "Which currency should totals use?"));
    await dispatcher.idle();

    expect(board.card("1").state).toBe("Blocked");
    expect(board.comments[0]?.markdown).toContain("Which currency");
  });

  it("moves the card to the failure state and explains why when the agent crashes", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    runner.runFor("1").crash(new Error("sandbox could not start"));
    await dispatcher.idle();

    expect(board.card("1").state).toBe("Blocked");
    expect(board.comments[0]?.markdown).toBe("Agent failed: sandbox could not start");
  });

  it("stops the agent when a human moves the card out of the claim state, and leaves the card where the human put it", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    await board.moveCard("1", "Backlog");
    await dispatcher.tick();
    await dispatcher.idle();

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.card("1").state).toBe("Backlog");
    expect(board.comments[0]?.markdown).toBe("Agent stopped: card was moved to a state the dispatcher does not watch.");
  });

  it("re-queues a card left in a claim state with no agent, then runs it again", async () => {
    const { board, runner, dispatcher } = setup([card("1", { state: "In Progress" })]);

    await dispatcher.tick();
    expect(board.card("1").state).toBe("Ready");
    expect(runner.runs).toHaveLength(0);

    await dispatcher.tick();
    expect(runner.runs).toHaveLength(1);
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

    expect(board.card("1").state).toBe("Reviewing");
    expect(runner.runs.map((entry) => entry.job.rule.role)).toEqual(["builder", "reviewer"]);
  });

  it("stopAll aborts running agents and reports on their cards without moving them", async () => {
    const { board, runner, dispatcher } = setup([card("1")]);
    await dispatcher.tick();

    await dispatcher.stopAll("the dispatcher was shut down");

    expect(runner.runFor("1").signal.aborted).toBe(true);
    expect(board.card("1").state).toBe("In Progress");
    expect(board.comments[0]?.markdown).toBe("Agent stopped: the dispatcher was shut down.");
  });

  it("keeps dispatching other cards when the board rejects an update for one of them", async () => {
    class FlakyBoard extends InMemoryBoard {
      override async moveCard(cardId: string, state: string): Promise<void> {
        if (cardId === "1") throw new Error("rate limited");
        return super.moveCard(cardId, state);
      }
    }
    const board = new FlakyBoard(STATES, [card("1"), card("2")]);
    const runner = new ControlledRunner();
    const dispatcher = new Dispatcher(board, runner, config(), silent);

    await dispatcher.tick();

    expect(board.card("1").state).toBe("Ready");
    expect(runner.runs.map((entry) => entry.job.card.id)).toEqual(["2"]);
  });
});
