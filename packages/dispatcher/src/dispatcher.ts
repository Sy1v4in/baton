import type { CardVerdict, DispatcherStatus, NewEvent, NewStatus, RecordsWriter, RunClosing, RunHandle } from "@kanban-agents/dispatcher-records";
import type { Board, Card, CardListing, IgnoredCard } from "./board.ts";
import type { DispatcherConfig, Rule, SandboxTarget } from "./rules.ts";

/** The ignored reason only the dispatcher can judge: the board knows nothing of harnesses. */
const UNSUPPORTED_TARGET = "sandbox target not supported by the rule's harness";

/**
 * Where a running agent's activity goes: its run's timeline (agent events), the values to redact from it, and,
 * inside the run's directory, the file Sandcastle logs to and the directory its transcript is captured into.
 */
export type RunSink = Pick<RunHandle, "append" | "addSecrets" | "sandcastleLog" | "transcriptDir">;

export type AgentJob = {
  card: Card;
  rule: Rule;
  target: SandboxTarget;
  /** The run's records; absent when they could not be opened, which never stops the agent. */
  run?: RunSink;
};

export type AgentOutcome = {
  status: "done" | "blocked";
  summary: string;
  branch: string;
  commits: string[];
};

/** Runs one agent to completion. Must reject when `signal` aborts. */
export interface AgentRunner {
  /** Whether the rule's harness runs on `target`. Asked before the claim: a card it cannot run is never claimed. */
  supports(rule: Rule, target: SandboxTarget): boolean;
  run(job: AgentJob, signal: AbortSignal): Promise<AgentOutcome>;
  /** Brings the code new runs fork from up to date. Called at most once per tick, before its first run starts. */
  refreshBase(): Promise<void>;
}

/** Publishes finished agent work (push the branch, open a pull request). Returns null on boards that publish nothing. */
export interface Publisher {
  publish(card: Card, outcome: AgentOutcome): Promise<{ url: string } | null>;
}

export type Logger = Pick<Console, "info" | "warn" | "error">;

export type DispatcherOptions = {
  /** Where every run is recorded, from its claim to its outcome. */
  records: RecordsWriter;
  /** The board's id in the records, e.g. `linear:MEN` or `github:acme/projects/3`. */
  boardId: string;
  /** The repositories the board's cards land in (`owner/repo`), named in the dispatcher status. */
  repositories: string[];
  /** How long the dispatcher waits between ticks; the dashboard judges its liveness from it. */
  pollIntervalMs: number;
  /** The dashboard's base URL (`DASHBOARD_URL`). When set, every comment about a run ends with a link to its page. */
  dashboardUrl?: string;
  publisher?: Publisher;
  log?: Logger;
};

type RunningJob = {
  /** The card as claimed: its key and title name the run in the dispatcher status. */
  card: Card;
  rule: Rule;
  controller: AbortController;
  /** Set once the run is over, so the dispatcher's own state changes are not mistaken for a human move. */
  finishing: boolean;
  done: Promise<void>;
  /** The run's records; absent when they could not be opened, which never stops the agent. */
  run?: RunHandle;
};

/**
 * Level-triggered: each tick reads the current state of every watched card and
 * reconciles it with the running agents. Nothing depends on seeing individual
 * transitions, so a restart or a missed poll heals on the next tick.
 */
export class Dispatcher {
  private readonly running = new Map<string, RunningJob>();
  /** The latest base fetch; the one at startup succeeded, or the dispatcher would not be running. */
  private baseFetch: DispatcherStatus["baseFetch"] = "ok";
  /** The latest of the polls failing in a row; cleared by the next successful poll. */
  private pollFailure: DispatcherStatus["lastPollFailure"];
  private readonly ruleByTrigger: Map<string, Rule>;
  private readonly ruleByClaim: Map<string, Rule>;
  private readonly triggerStates: string[];
  private readonly claimStates: string[];
  private readonly board: Board;
  private readonly runner: AgentRunner;
  private readonly publisher: Publisher | undefined;
  private readonly config: DispatcherConfig;
  private readonly records: RecordsWriter;
  private readonly boardId: string;
  private readonly repositories: string[];
  private readonly pollIntervalMs: number;
  private readonly dashboardUrl: string | undefined;
  private readonly log: Logger;

  constructor(board: Board, runner: AgentRunner, config: DispatcherConfig, options: DispatcherOptions) {
    this.board = board;
    this.runner = runner;
    this.config = config;
    this.records = options.records;
    this.boardId = options.boardId;
    this.repositories = options.repositories;
    this.pollIntervalMs = options.pollIntervalMs;
    this.dashboardUrl = options.dashboardUrl;
    this.publisher = options.publisher;
    this.log = options.log ?? console;
    this.ruleByTrigger = new Map(config.rules.map((rule) => [rule.trigger, rule]));
    this.ruleByClaim = new Map(config.rules.map((rule) => [rule.claim, rule]));
    this.triggerStates = [...this.ruleByTrigger.keys()];
    this.claimStates = [...this.ruleByClaim.keys()];
  }

  async tick(): Promise<void> {
    let listing: CardListing;
    try {
      listing = await this.board.listCards({
        triggerStates: this.triggerStates,
        claimStates: this.claimStates,
        label: this.config.label,
        running: [...this.running.keys()],
      });
    } catch (error) {
      // The status still says the dispatcher is alive, and why nothing moves; the caller reports the failure.
      const count = (this.pollFailure?.count ?? 0) + 1;
      this.pollFailure = { message: describe(error), count, at: new Date().toISOString() };
      await this.writeStatus([]);
      throw error;
    }
    this.pollFailure = undefined;
    const { cards } = listing;
    this.cancelMovedCards(listing);

    // Shared by every start of this tick, and only made when one happens: an idle tick never reaches the remote.
    let baseRefreshed: Promise<void> | undefined;
    const waiting: CardVerdict[] = [];
    const ignored: CardVerdict[] = listing.ignored
      // A running card the board now ignores is being stopped: it stays a running card until its agent is gone.
      .filter((card) => !this.running.has(card.id))
      .map((card) => verdictOn(card, "ignored", { reason: card.reason }));
    for (const card of cards) {
      if (this.running.has(card.id)) continue;
      try {
        const claimedBy = this.ruleByClaim.get(card.state);
        if (claimedBy) {
          await this.staleClaim(card, claimedBy);
          continue;
        }
        const rule = this.ruleByTrigger.get(card.state);
        if (!rule) continue;
        const target: SandboxTarget = card.labels.includes(this.config.cloudLabel) ? "cloud" : "local";
        // Checked before the claim: a run that cannot start must leave the card where the human can fix it.
        if (!this.runner.supports(rule, target)) {
          ignored.push(verdictOn(card, "ignored", { reason: UNSUPPORTED_TARGET }));
          continue;
        }
        if (this.running.size >= this.config.maxConcurrent) {
          waiting.push(verdictOn(card, "waiting", { reason: "no free slot" }));
          continue;
        }
        try {
          await (baseRefreshed ??= this.refreshBase());
        } catch (error) {
          // A failed refresh leaves the card in its trigger state: no agent ever starts on stale code.
          waiting.push(verdictOn(card, "waiting", { reason: "base fetch failing" }));
          throw error;
        }
        try {
          await this.start(card, rule, target);
        } catch (error) {
          // Still in its trigger state, and retried next tick: it waits, for a board that accepts the claim.
          waiting.push(verdictOn(card, "waiting", { reason: `claim failed: ${firstLine(describe(error))}` }));
          throw error;
        }
      } catch (error) {
        // One card the board refuses to update must not starve the others; it is retried next tick.
        this.log.error(`${card.key}: ${describe(error)}`);
      }
    }
    await this.writeStatus([...waiting, ...ignored]);
  }

  /** Refreshes the base and remembers how it went: an idle tick keeps reporting the latest fetch. */
  private async refreshBase(): Promise<void> {
    try {
      await this.runner.refreshBase();
      this.baseFetch = "ok";
    } catch (error) {
      this.baseFetch = "failed";
      throw error;
    }
  }

  /**
   * Called once at startup, before the first tick: refuses the board when another live dispatcher on this host
   * watches it (ADR 0007), else records this dispatcher as the board's. Unlike a tick's status, a failure is fatal.
   * Then closes as `interrupted` the runs of the board a previous process left open: only once the board is
   * this dispatcher's, so the runs of another live dispatcher are never touched.
   */
  async takeBoard(): Promise<void> {
    await this.records.takeBoard(this.status([]));
    try {
      const interrupted = await this.records.closeOpenRuns(this.boardId);
      for (const run of interrupted) this.log.warn(`${run.cardKey}: run ${run.id} was left open by a previous dispatcher, closed as interrupted`);
    } catch (error) {
      // Records are for the operator: a run left open only looks presumed interrupted on the dashboard.
      this.log.warn(`could not close the interrupted runs: ${describe(error)}`);
    }
  }

  /** What the dispatcher sees now: its slots, its latest base fetch and poll failure, and the verdict on each card. */
  private status(notRunning: CardVerdict[]): NewStatus {
    const running = [...this.running.values()].map((job) => verdictOn(job.card, "running", { runId: job.run?.id }));
    return {
      boardId: this.boardId,
      repositories: this.repositories,
      pollIntervalMs: this.pollIntervalMs,
      slots: { used: this.running.size, max: this.config.maxConcurrent },
      baseFetch: this.baseFetch,
      ...definedOnly({ lastPollFailure: this.pollFailure }),
      verdicts: [...running, ...notRunning],
    };
  }

  /** Replaces the board's dispatcher status with what this tick saw. Like the runs, it is only logged when it fails. */
  private async writeStatus(notRunning: CardVerdict[]): Promise<void> {
    try {
      await this.records.writeStatus(this.status(notRunning));
    } catch (error) {
      this.log.warn(`could not record the dispatcher status: ${describe(error)}`);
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

  /**
   * Stops every agent whose card no longer qualifies in its claim state, saying why: where the card went (and why the
   * board ignores it there), or the label gate it lost.
   */
  private cancelMovedCards({ cards, ignored, departed }: CardListing): void {
    const qualifying = new Map<string, Card | IgnoredCard>([...cards, ...ignored].map((card) => [card.id, card]));
    const departedById = new Map(departed.map((card) => [card.id, card]));
    for (const [cardId, job] of this.running) {
      if (job.finishing || job.controller.signal.aborted) continue;
      const listed = qualifying.get(cardId);
      if (listed?.state === job.rule.claim) continue;
      job.controller.abort(new Error(this.whyStopped(listed ?? departedById.get(cardId), job.rule)));
    }
  }

  /** Why a running card's agent stops, from the card as the board lists it now (`undefined`: the board lost it). */
  private whyStopped(card: Card | IgnoredCard | undefined, rule: Rule): string {
    if (card === undefined) return "card left the states the dispatcher watches";
    if (card.state !== rule.claim) {
      const why = "reason" in card ? ` (ignored: ${card.reason})` : "";
      return `card was moved to "${card.state}"${why}`;
    }
    const { label } = this.config;
    if (label !== undefined && !card.labels.includes(label)) return `card in "${card.state}" no longer carries the label gate "${label}"`;
    return `card in "${card.state}" no longer qualifies for the dispatcher`;
  }

  /**
   * A card left in a claim state with no agent behind it (restart, failed update): comment and block it. Its run is
   * already closed (by the startup sweep, or by its own ending), so the comment only links to the card's latest run.
   */
  private async staleClaim(card: Card, rule: Rule): Promise<void> {
    this.log.warn(`${card.key}: stale claim in "${card.state}", moving to "${rule.failure}"`);
    await this.board.comment(
      card.id,
      "No agent is working on this card (dispatcher restart or failed update). Work may exist on the branch. " +
        `Move the card back to "${rule.trigger}" to dispatch it again.${await this.latestRunLink(card)}`,
      rule.role,
    );
    await this.board.moveCard(card.id, rule.failure);
  }

  /** The link to the card's latest run, or nothing without a dashboard URL or a recorded run. */
  private async latestRunLink(card: Card): Promise<string> {
    if (!this.dashboardUrl) return "";
    let runId: string | null;
    try {
      runId = await this.records.latestRunId(card.repository, card.key);
    } catch (error) {
      // Records are for the operator: the comment goes out without its link.
      this.log.warn(`${card.key}: could not find the card's latest run: ${describe(error)}`);
      return "";
    }
    return runId ? `\n\n[Open the run](${runUrl(this.dashboardUrl, runId)})` : "";
  }

  private async start(card: Card, rule: Rule, target: SandboxTarget): Promise<void> {
    const job: RunningJob = { card, rule, controller: new AbortController(), finishing: false, done: Promise.resolve() };
    // Registered before the claim so the next tick never sees a claimed card without its job.
    this.running.set(card.id, job);
    const driver = `${rule.model}@${rule.harness}`;
    try {
      await this.board.moveCard(card.id, rule.claim);
      if (this.board.claim) {
        try {
          await this.board.claim(card.id, driver);
        } catch (error) {
          // Ownership markers are cosmetic; a failed claim must not lose the run.
          this.log.warn(`${card.key}: could not write ownership markers: ${describe(error)}`);
        }
      }
    } catch (error) {
      this.running.delete(card.id);
      throw error;
    }
    job.run = await this.openRun(card, rule, target);
    await this.record(card, job, "claim", `Claimed: "${rule.trigger}" -> "${rule.claim}" (${driver}, ${target} sandbox)`);
    try {
      await this.commentOnRun(card, job, formatRunStarted(job.run?.id, driver, target), '"Run started"');
    } catch (error) {
      // Like the ownership markers, the announcement must not lose the run.
      this.log.warn(`${card.key}: could not announce the run: ${describe(error)}`);
    }
    this.log.info(`${card.key}: "${rule.trigger}" -> ${rule.role} agent (${rule.harness}, ${target} sandbox)`);
    job.done = this.execute({ card, rule, target, run: job.run }, job);
  }

  private async openRun(card: Card, rule: Rule, target: SandboxTarget): Promise<RunHandle | undefined> {
    try {
      return await this.records.openRun({
        repository: card.repository,
        cardKey: card.key,
        cardTitle: card.title,
        cardUrl: card.url,
        boardId: this.boardId,
        role: rule.role,
        harness: rule.harness,
        model: rule.model,
        target,
        branch: branchFor(card.key),
      });
    } catch (error) {
      // Records are for the operator; a failed write must not lose the run.
      this.log.warn(`${card.key}: could not record the run: ${describe(error)}`);
      return undefined;
    }
  }

  private async execute(agentJob: AgentJob, job: RunningJob): Promise<void> {
    const { card, rule } = agentJob;
    // Decided before the board is updated, so the run closes with its outcome even when the board refuses.
    let closing: RunClosing | undefined;
    try {
      let outcome: AgentOutcome;
      try {
        outcome = await this.runner.run(agentJob, job.controller.signal);
      } catch (error) {
        job.finishing = true;
        const { signal } = job.controller;
        const ended = signal.aborted
          ? ({ outcome: "stopped", summary: `Agent stopped: ${describe(signal.reason)}` } as const)
          : ({ outcome: "failed", summary: `Agent failed: ${describe(error)}` } as const);
        closing = ended;
        await this.reportFailure(card, job, ended);
        return;
      }
      job.finishing = true;
      await this.record(card, job, "outcome", `Agent reported ${outcome.status}`);
      const report = { branch: outcome.branch, commits: outcome.commits, summary: outcome.summary };
      const success = outcome.status === "done";
      let prUrl: string | null = null;
      if (success && this.publisher) {
        try {
          prUrl = (await this.publisher.publish(card, outcome))?.url ?? null;
        } catch (error) {
          // The agent's work exists on the branch; publishing failed. Never re-run it.
          const failed = `Publishing failed: ${describe(error)}`;
          closing = { outcome: "failed", ...report, summary: failed };
          await this.record(card, job, "publish", failed);
          await this.commentOnRun(card, job, failed, '"Publishing failed"');
          await this.moveRun(card, job, rule.failure);
          this.log.error(`${card.key}: ${rule.role} publishing failed: ${describe(error)}`);
          return;
        }
        if (prUrl) await this.record(card, job, "publish", `Published ${prUrl}`);
      }
      closing = { outcome: outcome.status, ...report, pullRequestUrl: prUrl ?? undefined };
      const next = success ? rule.success : rule.failure;
      await this.commentOnRun(card, job, formatOutcome(outcome, prUrl), "the agent's report");
      await this.moveRun(card, job, next);
      this.log.info(`${card.key}: ${rule.role} ${outcome.status} -> "${next}"`);
    } catch (boardError) {
      // The card stays in its claim state; a later tick turns it into a stale claim.
      this.log.error(`${card.key}: could not update the card: ${describe(boardError)}`);
    } finally {
      if (closing) await this.closeRun(card, job, closing);
      this.running.delete(card.id);
    }
  }

  /** Reports a run that ended without an agent report: stopped by its abort signal, or failed. */
  private async reportFailure(card: Card, job: RunningJob, closing: { outcome: "stopped" | "failed"; summary: string }): Promise<void> {
    const { rule } = job;
    if (closing.outcome === "stopped") {
      // The human (or a shutdown) decided where the card goes; leave its state alone.
      this.log.info(`${card.key}: ${closing.summary} (${rule.role})`);
      await this.record(card, job, "cancel", closing.summary);
      await this.commentOnRun(card, job, `${closing.summary}.`, '"Agent stopped"');
      return;
    }
    this.log.error(`${card.key}: ${closing.summary} (${rule.role})`);
    await this.record(card, job, "outcome", closing.summary);
    await this.commentOnRun(card, job, closing.summary, '"Agent failed"');
    await this.moveRun(card, job, rule.failure);
  }

  /** Comments on the run's card, ending with the run link when a dashboard URL is set, and records it. */
  private async commentOnRun(card: Card, job: RunningJob, markdown: string, label: string): Promise<void> {
    const link = this.dashboardUrl && job.run ? `\n\n[Open the run](${runUrl(this.dashboardUrl, job.run.id)})` : "";
    await this.board.comment(card.id, `${markdown}${link}`, job.rule.role);
    await this.record(card, job, "comment", `Posted ${label}`);
  }

  private async moveRun(card: Card, job: RunningJob, state: string): Promise<void> {
    await this.board.moveCard(card.id, state);
    await this.record(card, job, "move", `Moved to "${state}"`);
  }

  /** Appends a dispatcher event to the run's timeline. Records are for the operator: a failed write is only logged. */
  private async record(card: Card, job: RunningJob, kind: NewEvent["kind"], text: string): Promise<void> {
    try {
      await job.run?.append({ source: "dispatcher", kind, text });
    } catch (error) {
      this.log.warn(`${card.key}: could not record a ${kind} event: ${describe(error)}`);
    }
  }

  private async closeRun(card: Card, job: RunningJob, closing: RunClosing): Promise<void> {
    try {
      await job.run?.close(closing);
    } catch (error) {
      this.log.warn(`${card.key}: could not record the run outcome: ${describe(error)}`);
    }
  }
}

/** The run's page on the dashboard. Run ids are path-like (`owner/repo/key/n`), so each segment is encoded on its own. */
function runUrl(dashboardUrl: string, runId: string): string {
  return `${dashboardUrl.replace(/\/+$/, "")}/runs/${runId.split("/").map(encodeURIComponent).join("/")}`;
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

/** Without a recorded run (the records failed), the announcement still names the driver and the target. */
function formatRunStarted(runId: string | undefined, driver: string, target: SandboxTarget): string {
  const lines = [runId ? `**Run started:** \`${runId}\`` : "**Run started**", `**Driver:** \`${driver}\``, `**Sandbox:** ${target}`];
  return lines.join("\n");
}

function verdictOn(card: Card, verdict: CardVerdict["verdict"], details: Pick<CardVerdict, "reason" | "runId">): CardVerdict {
  return { repository: card.repository, cardKey: card.key, title: card.title, verdict, ...definedOnly(details) };
}

/** The status is JSON: a field left undefined is left out rather than written as nothing. */
function definedOnly<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export function branchFor(cardKey: string): string {
  return `agent/${cardKey.toLowerCase()}`;
}

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/** A verdict's reason is one line on a panel: an error's first line says what went wrong. */
function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}
