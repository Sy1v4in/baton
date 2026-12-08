import type { Board, Card } from "./board.ts";
import type { DispatcherConfig, Rule, SandboxTarget } from "./rules.ts";

export type AgentJob = { card: Card; rule: Rule; target: SandboxTarget };

export type AgentOutcome = {
  status: "done" | "blocked";
  summary: string;
  branch: string;
  commits: string[];
};

/** Runs one agent to completion. Must reject when `signal` aborts. */
export interface AgentRunner {
  run(job: AgentJob, signal: AbortSignal): Promise<AgentOutcome>;
  /** Brings the code new runs fork from up to date. Called at most once per tick, before its first run starts. */
  refreshBase(): Promise<void>;
}

/** Publishes finished agent work (push the branch, open a pull request). Returns null on boards that publish nothing. */
export interface Publisher {
  publish(card: Card, outcome: AgentOutcome): Promise<{ url: string } | null>;
}

export type Logger = Pick<Console, "info" | "warn" | "error">;

type RunningJob = {
  rule: Rule;
  controller: AbortController;
  /** Set once the run is over, so the dispatcher's own state changes are not mistaken for a human move. */
  finishing: boolean;
  done: Promise<void>;
};

/**
 * Level-triggered: each tick reads the current state of every watched card and
 * reconciles it with the running agents. Nothing depends on seeing individual
 * transitions, so a restart or a missed poll heals on the next tick.
 */
export class Dispatcher {
  private readonly running = new Map<string, RunningJob>();
  private readonly ruleByTrigger: Map<string, Rule>;
  private readonly ruleByClaim: Map<string, Rule>;
  private readonly watchedStates: string[];
  private readonly board: Board;
  private readonly runner: AgentRunner;
  private readonly publisher: Publisher | undefined;
  private readonly config: DispatcherConfig;
  private readonly log: Logger;

  constructor(
    board: Board,
    runner: AgentRunner,
    config: DispatcherConfig,
    publisher: Publisher | undefined = undefined,
    log: Logger = console,
  ) {
    this.board = board;
    this.runner = runner;
    this.publisher = publisher;
    this.config = config;
    this.log = log;
    this.ruleByTrigger = new Map(config.rules.map((rule) => [rule.trigger, rule]));
    this.ruleByClaim = new Map(config.rules.map((rule) => [rule.claim, rule]));
    this.watchedStates = [...new Set(config.rules.flatMap((rule) => [rule.trigger, rule.claim]))];
  }

  async tick(): Promise<void> {
    const cards = await this.board.listCards({ states: this.watchedStates, label: this.config.label });
    this.cancelMovedCards(new Map(cards.map((card) => [card.id, card])));

    // Shared by every start of this tick, and only made when one happens: an idle tick never reaches the remote.
    let baseRefreshed: Promise<void> | undefined;
    for (const card of cards) {
      if (this.running.has(card.id)) continue;
      try {
        const claimedBy = this.ruleByClaim.get(card.state);
        if (claimedBy) {
          await this.staleClaim(card, claimedBy);
          continue;
        }
        const rule = this.ruleByTrigger.get(card.state);
        if (rule && this.running.size < this.config.maxConcurrent) {
          // A failed refresh leaves the card in its trigger state: no agent ever starts on stale code.
          await (baseRefreshed ??= this.runner.refreshBase());
          await this.start(card, rule);
        }
      } catch (error) {
        // One card the board refuses to update must not starve the others; it is retried next tick.
        this.log.error(`${card.key}: ${describe(error)}`);
      }
    }
  }

  /** Aborts every running agent and waits for each to report back on its card. */
  async stopAll(reason: string): Promise<void> {
    for (const job of this.running.values()) job.controller.abort(new Error(reason));
    await this.idle();
  }

  async idle(): Promise<void> {
    await Promise.all([...this.running.values()].map((job) => job.done));
  }

  private cancelMovedCards(cardsById: Map<string, Card>): void {
    for (const [cardId, job] of this.running) {
      if (job.finishing || job.controller.signal.aborted) continue;
      const card = cardsById.get(cardId);
      if (card?.state === job.rule.claim) continue;
      const where = card ? `"${card.state}"` : "a state the dispatcher does not watch";
      job.controller.abort(new Error(`card was moved to ${where}`));
    }
  }

  /** A card left in a claim state with no agent behind it (restart, failed update): comment and block it. */
  private async staleClaim(card: Card, rule: Rule): Promise<void> {
    this.log.warn(`${card.key}: stale claim in "${card.state}", moving to "${rule.failure}"`);
    await this.board.comment(
      card.id,
      "No agent is working on this card (dispatcher restart or failed update). Work may exist on the branch. " +
        `Move the card back to "${rule.trigger}" to dispatch it again.`,
      rule.role,
    );
    await this.board.moveCard(card.id, rule.failure);
  }

  private async start(card: Card, rule: Rule): Promise<void> {
    const job: RunningJob = { rule, controller: new AbortController(), finishing: false, done: Promise.resolve() };
    // Registered before the claim so the next tick never sees a claimed card without its job.
    this.running.set(card.id, job);
    try {
      await this.board.moveCard(card.id, rule.claim);
      if (this.board.claim) {
        try {
          await this.board.claim(card.id, `${rule.model}@${rule.harness}`);
        } catch (error) {
          // Ownership markers are cosmetic; a failed claim must not lose the run.
          this.log.warn(`${card.key}: could not write ownership markers: ${describe(error)}`);
        }
      }
    } catch (error) {
      this.running.delete(card.id);
      throw error;
    }
    const target: SandboxTarget = card.labels.includes(this.config.cloudLabel) ? "cloud" : "local";
    this.log.info(`${card.key}: "${rule.trigger}" -> ${rule.role} agent (${rule.harness}, ${target} sandbox)`);
    job.done = this.execute({ card, rule, target }, job);
  }

  private async execute(agentJob: AgentJob, job: RunningJob): Promise<void> {
    const { card, rule } = agentJob;
    try {
      let outcome: AgentOutcome;
      try {
        outcome = await this.runner.run(agentJob, job.controller.signal);
      } catch (error) {
        job.finishing = true;
        await this.reportFailure(card, rule, job.controller.signal, error);
        return;
      }
      job.finishing = true;
      const success = outcome.status === "done";
      let prUrl: string | null = null;
      if (success && this.publisher) {
        try {
          prUrl = (await this.publisher.publish(card, outcome))?.url ?? null;
        } catch (error) {
          // The agent's work exists on the branch; publishing failed. Never re-run it.
          await this.board.comment(card.id, `Publishing failed: ${describe(error)}`, rule.role);
          await this.board.moveCard(card.id, rule.failure);
          this.log.error(`${card.key}: ${rule.role} publishing failed: ${describe(error)}`);
          return;
        }
      }
      const next = success ? rule.success : rule.failure;
      await this.board.comment(card.id, formatOutcome(outcome, prUrl), rule.role);
      await this.board.moveCard(card.id, next);
      this.log.info(`${card.key}: ${rule.role} ${outcome.status} -> "${next}"`);
    } catch (boardError) {
      // The card stays in its claim state; a later tick turns it into a stale claim.
      this.log.error(`${card.key}: could not update the card: ${describe(boardError)}`);
    } finally {
      this.running.delete(card.id);
    }
  }

  private async reportFailure(card: Card, rule: Rule, signal: AbortSignal, error: unknown): Promise<void> {
    if (signal.aborted) {
      // The human (or a shutdown) decided where the card goes; leave its state alone.
      this.log.info(`${card.key}: ${rule.role} stopped, ${describe(signal.reason)}`);
      await this.board.comment(card.id, `Agent stopped: ${describe(signal.reason)}.`, rule.role);
      return;
    }
    this.log.error(`${card.key}: ${rule.role} failed: ${describe(error)}`);
    await this.board.comment(card.id, `Agent failed: ${describe(error)}`, rule.role);
    await this.board.moveCard(card.id, rule.failure);
  }
}

export function formatOutcome(outcome: AgentOutcome, prUrl: string | null = null): string {
  const commits = outcome.commits.length > 0 ? outcome.commits.map((sha) => `\`${sha.slice(0, 9)}\``).join(", ") : "none";
  const lines = [
    `**Status:** ${outcome.status}`,
    `**Branch:** \`${outcome.branch}\``,
    `**Commits:** ${commits}`,
  ];
  if (prUrl) lines.push(`**Pull request:** ${prUrl}`);
  lines.push("", outcome.summary);
  return lines.join("\n");
}

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
