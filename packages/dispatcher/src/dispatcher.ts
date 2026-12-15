import { fileURLToPath } from "node:url";
import {
  type BoardId,
  type CardVerdict,
  type DispatcherStatus,
  type NewEvent,
  type NewStatus,
  type RecordsWriter,
  type Repository,
  type RunClosing,
  type RunHandle,
  type RunId,
  runPath,
} from "@baton/dispatcher-records";
import type { BaseRef } from "./base.ts";
import type { Board, Card, CardId, CardListing, IgnoredCard } from "./board.ts";
import { branchFor, integrationBranchOf } from "./branches.ts";
import type { DispatcherConfig, Rule, SandboxTarget } from "./rules.ts";
import { type RunCommand, runDecider, type RunEnding, type RunEvent, type RunFlow, type RunStage } from "./run.ts";
import {
  type BaseFetch,
  type Decider,
  type StartFailure,
  type TickCommand,
  type TickEvent,
  tickDecider,
  type TickState,
  verdictOn,
} from "./tick.ts";

/**
 * Where a running agent's activity goes: its run's timeline (agent events), the values to redact from it, and,
 * inside the run's directory, the file the agent runner logs to and the directory its transcript is captured into.
 */
export type RunSink = Pick<RunHandle, "append" | "addSecrets" | "runnerLog" | "transcriptDir">;

export type AgentJob = {
  card: Card;
  rule: Rule;
  target: SandboxTarget;
  /** The branch the agent works on and the host publishes from. An existing branch keeps its history. */
  branch: string;
  /** The ref `branch` forks from when it does not exist yet. */
  base: string;
  /** The run's records; absent when they could not be opened, which never stops the agent. */
  run?: RunSink;
  /** Extra prompt values for a role's own prompt, merged over the card's (e.g. the integrator's integration branch). */
  promptArgs?: Record<string, string>;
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
}

/** Publishes finished agent work (push the branch, open a pull request). Returns null on boards that publish nothing. */
export interface Publisher {
  publish(card: Card, outcome: AgentOutcome): Promise<{ url: string } | null>;
}

/** How landing a sub-card's branch on its integration branch went: pushed with its rebased commits, or conflicting. */
export type Landing = { status: "landed"; commits: string[] } | { status: "conflict"; files: string[] };

/** How closing a spec's branch went: pushed, or the lease was rejected because the remote moved. */
export type Closing = { status: "pushed" } | { status: "lease-rejected" };

/**
 * A spec's integration branch on the repository's remote (ADR 0009), worked on host-side without ever touching the
 * branch checked out in the host repository. Absent when the repository does not publish.
 */
export interface IntegrationBranches {
  /** Creates the branch on the remote from the fetched base when it is missing; an existing one is kept as is. */
  ensure(name: string): Promise<void>;
  /** Fetches the branch, and returns the ref a sub-card forks from. */
  refresh(name: string): Promise<string>;
  /** Rebases `branch` onto the fetched tip of the integration branch `name` and pushes it there fast-forward. */
  land(name: string, branch: string): Promise<Landing>;
  /**
   * Points the host's own branch `name` at its fetched tip. A closing run works on that branch, and an existing one
   * keeps its history: without this it would start from a previous run's leftovers, not from what `land` pushed.
   */
  reset(name: string): Promise<void>;
  /**
   * Pushes the integration branch with `--force-with-lease` against the tip fetched before the closing integrator
   * ran (still in the remote-tracking ref, which the run never refreshes). `lease-rejected` when the remote moved:
   * the caller restarts the integrator from the new tip. Any other push failure is thrown.
   */
  close(name: string): Promise<Closing>;
  /**
   * Fetches the branch and tells whether it holds commits the fetched base does not: work integrated under autopilot
   * and not shipped yet. A missing branch holds none.
   */
  undelivered(name: string): Promise<boolean>;
}

export type Logger = Pick<Console, "info" | "warn" | "error">;

export type DispatcherOptions = {
  /** The ref new agent branches fork from, refreshed at most once per tick, before its first run starts. */
  base: BaseRef;
  /** Where every run is recorded, from its claim to its outcome. */
  records: RecordsWriter;
  /** The board's id in the records, e.g. `linear:MEN` or `github:acme/projects/3`. */
  boardId: BoardId;
  /** The repositories the board's cards land in (`owner/repo`), named in the dispatcher status. */
  repositories: Repository[];
  /** How long the dispatcher waits between ticks; the dashboard judges its liveness from it. */
  pollIntervalMs: number;
  /** The dashboard's base URL (`DASHBOARD_URL`). When set, every comment about a run ends with a link to its page. */
  dashboardUrl?: string;
  publisher?: Publisher;
  /** The integration branches sub-cards build on; with the publisher, what lets specs and sub-cards run at all. */
  integration?: IntegrationBranches;
  log?: Logger;
};

/** A started run: its card as claimed, whose key and title name the run in the dispatcher status. */
type RunningJob = Omit<AgentJob, "run"> & {
  controller: AbortController;
  /**
   * Set while no agent runs, from the moment one returns until the next one starts, so the dispatcher's own state
   * changes are not mistaken for a human move; while an agent runs, a human move stops it.
   */
  finishing: boolean;
  /**
   * The integration branch the run lands on: a sub-card's under its spec's autopilot, fixed at its claim and kept
   * until its run ends, or a closing spec's own. Absent for any other card, which is published like a standalone card.
   */
  integrationBranch?: string;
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
  private readonly running = new Map<CardId, RunningJob>();
  /**
   * The specs this process claimed. A run is only ever closed as interrupted by the startup sweep, so an interrupted
   * closing run of one of these predates a human's move back to the claim: it no longer makes the spec a stale claim.
   */
  private readonly specsClaimedHere = new Set<CardId>();
  /** The latest base fetch; the one at startup succeeded, or the dispatcher would not be running. */
  private baseFetch: DispatcherStatus["baseFetch"] = "ok";
  /** The latest of the polls failing in a row; cleared by the next successful poll. */
  private pollFailure: DispatcherStatus["lastPollFailure"];
  private readonly decider: Decider<TickState, TickCommand, TickEvent>;
  private readonly triggerStates: string[];
  private readonly claimStates: string[];
  private readonly board: Board;
  private readonly base: BaseRef;
  private readonly runner: AgentRunner;
  private readonly publisher: Publisher | undefined;
  private readonly integration: IntegrationBranches | undefined;
  private readonly config: DispatcherConfig;
  private readonly records: RecordsWriter;
  private readonly boardId: BoardId;
  private readonly repositories: Repository[];
  private readonly pollIntervalMs: number;
  private readonly dashboardUrl: string | undefined;
  private readonly log: Logger;

  constructor(board: Board, runner: AgentRunner, config: DispatcherConfig, options: DispatcherOptions) {
    this.board = board;
    this.runner = runner;
    this.base = options.base;
    this.config = config;
    this.records = options.records;
    this.boardId = options.boardId;
    this.repositories = options.repositories;
    this.pollIntervalMs = options.pollIntervalMs;
    this.dashboardUrl = options.dashboardUrl;
    this.publisher = options.publisher;
    this.integration = options.integration;
    this.log = options.log ?? console;
    this.triggerStates = config.rules.map((rule) => rule.trigger);
    this.claimStates = config.rules.map((rule) => rule.claim);
    this.decider = tickDecider({
      rules: config.rules,
      doneState: config.doneState,
      waitingState: config.waitingState,
      publishes: this.publisher !== undefined && this.integration !== undefined,
      supports: (rule, target) => runner.supports(rule, target),
    });
  }

  /**
   * One tick: every listed card is a command to the tick's decider, whose events are carried out here, and what the
   * board and git answered goes back to it as the next command, until nothing is left to carry out for that card.
   */
  async tick(): Promise<void> {
    const listing = await this.poll();
    this.cancelMovedCards(listing);
    const { decide, evolve } = this.decider;
    let state = this.decider.initialState();
    for (const card of [...listing.ignored, ...(await this.byPriority(listing.cards))]) {
      const freeSlots = this.config.maxConcurrent - this.running.size;
      let command: TickCommand | undefined = { type: "Triage", card, running: this.running.has(card.id), freeSlots };
      while (command) {
        const events = decide(command, state);
        state = events.reduce(evolve, state);
        command = await this.carryOut(events);
      }
    }
    // An idle tick keeps reporting the latest fetch.
    if (state.baseFetch.status !== "untried") this.baseFetch = state.baseFetch.status;
    await this.writeStatus([...state.waiting, ...state.ignored]);
  }

  /**
   * Slots go to the cards nearest the end of the board: the rightmost states first, in the board's own order of
   * states, then a column from top to bottom, which is the order the adapter lists it in (the sort is stable).
   */
  private async byPriority(cards: Card[]): Promise<Card[]> {
    const states = await this.board.states();
    const rank = (card: Card) => states.indexOf(card.state);
    return [...cards].sort((a, b) => rank(b) - rank(a));
  }

  /** Lists the watched cards. A failed poll still says the dispatcher is alive, and why nothing moves, then throws. */
  private async poll(): Promise<CardListing> {
    try {
      const listing = await this.board.listCards({
        triggerStates: this.triggerStates,
        claimStates: this.claimStates,
        running: this.runningCardsAndTheirSpecs(),
      });
      this.pollFailure = undefined;
      return listing;
    } catch (error) {
      const count = (this.pollFailure?.count ?? 0) + 1;
      this.pollFailure = { message: describe(error), count, at: new Date().toISOString() };
      await this.writeStatus([]);
      throw error;
    }
  }

  /**
   * Carries out a tick's events on the board, git and the records, and returns what they answered as the next
   * command. Never throws: one card the board refuses to update must not starve the others; it is retried next tick.
   */
  private async carryOut(events: TickEvent[]): Promise<TickCommand | undefined> {
    let next: TickCommand | undefined;
    for (const event of events) {
      switch (event.type) {
        case "CardWaited":
          if (event.cause !== undefined) this.log.error(`${event.card.key}: ${describe(event.cause)}`);
          break;
        case "ClaimFoundStale":
          await this.guarded(event.card, () => this.staleClaim(event.card, event.rule));
          break;
        case "SpecClaimRequested":
          next = await this.claimSpecFromTrigger(event);
          break;
        case "RunRequested":
          next = await this.requestRun(event);
          break;
        case "SpecReconciliationDue":
          next = await this.guarded(event.card, async () => ({
            type: "ReportSubCards",
            card: event.card,
            rule: event.rule,
            subCards: await this.board.subCards(event.card.id),
          }));
          break;
        case "SubCardPromotionRequested":
          await this.promote(event.subCard, event.trigger);
          break;
        case "SubCardsMissing":
          this.log.warn(`${event.card.key}: the board lists no sub-card for this spec, leaving it in "${event.card.state}"`);
          break;
        case "DeliveryCheckRequested":
          next = await this.checkDelivery(event);
          break;
        case "LatestRunCheckRequested":
          next = await this.guarded(event.card, async () => ({
            type: "ReportLatestRun",
            card: event.card,
            rule: event.rule,
            latestOutcome: (await this.records.latestRun(event.card.repository, event.card.key))?.outcome,
            claimedHere: this.specsClaimedHere.has(event.card.id),
            freeSlots: this.config.maxConcurrent - this.running.size,
          }));
          break;
        case "SpecFinishRequested":
          await this.guarded(event.card, () => this.finishSpec(event.card, event.rule));
          break;
        case "ClosingRequested": {
          const { integration } = this;
          if (integration) await this.guarded(event.card, () => this.startClosing(event.card, event.rule, integration));
          break;
        }
      }
    }
    return next;
  }

  /** Runs one step of a card, logging its failure: the card is left where it is, and the next tick tries again. */
  private async guarded<T>(card: Card, step: () => Promise<T>): Promise<T | undefined> {
    try {
      return await step();
    } catch (error) {
      this.log.error(`${card.key}: ${describe(error)}`);
      return undefined;
    }
  }

  /** Fetches the base the first time this tick needs it; once fetched, or failed, a tick never fetches it again. */
  private async fetchBase(fetch: BaseFetch): Promise<BaseFetch> {
    if (fetch.status !== "untried") return fetch;
    try {
      await this.base.refresh();
      return { status: "ok" };
    } catch (error) {
      return { status: "failed", error };
    }
  }

  /** Tells whether a finished spec's integration branch holds commits the base does not, both fetched this tick. */
  private async checkDelivery({ card, rule, baseFetch }: Extract<TickEvent, { type: "DeliveryCheckRequested" }>): Promise<TickCommand> {
    const fetched = await this.fetchBase(baseFetch);
    const report = (undelivered?: boolean): TickCommand => ({ type: "ReportDelivery", card, rule, baseFetch: fetched, undelivered });
    if (fetched.status === "failed") {
      this.log.error(`${card.key}: ${describe(fetched.error)}`);
      return report();
    }
    return report(await this.guarded(card, async () => this.integration?.undelivered(integrationBranchOf(card))));
  }

  /** Moves a sub-card autopilot promotes; one the board refuses to move does not hold back the others. */
  private async promote(subCard: Card, trigger: string): Promise<void> {
    try {
      await this.board.moveCard(subCard.id, trigger);
      this.log.info(`${subCard.key}: autopilot "${this.config.waitingState}" -> "${trigger}"`);
    } catch (error) {
      this.log.error(`${subCard.key}: could not promote the sub-card: ${describe(error)}`);
    }
  }

  private async claimSpecFromTrigger({ card, rule }: Extract<TickEvent, { type: "SpecClaimRequested" }>): Promise<TickCommand> {
    try {
      await this.claimSpec(card, rule);
      return { type: "ReportSpecClaim", card };
    } catch (error) {
      return { type: "ReportSpecClaim", card, failure: { error } };
    }
  }

  /**
   * Starts a requested run, step by step, and reports the step that failed: the base fetched (once per tick), the
   * integration branch of a sub-card under autopilot, created when missing and fetched now as the ref it forks from,
   * its delegated spec claimed first, then the card's own claim.
   */
  private async requestRun({ card, rule, landsOn, claimSpecFirst, baseFetch }: Extract<TickEvent, { type: "RunRequested" }>): Promise<TickCommand> {
    const fetched = await this.fetchBase(baseFetch);
    const report = (failure?: StartFailure, specClaimed?: CardId): TickCommand => ({ type: "ReportStart", card, baseFetch: fetched, specClaimed, failure });
    if (fetched.status === "failed") return report({ step: "base", error: fetched.error });
    let base = this.base.ref;
    if (landsOn !== undefined && this.integration !== undefined) {
      try {
        await this.integration.ensure(landsOn);
        base = await this.integration.refresh(landsOn);
      } catch (error) {
        return report({ step: "integration", error });
      }
    }
    if (claimSpecFirst !== undefined) {
      try {
        await this.claimSpec(claimSpecFirst, rule);
      } catch (error) {
        return report({ step: "spec claim", error });
      }
    }
    try {
      await this.start(card, rule, card.target, base, landsOn);
    } catch (error) {
      return report({ step: "claim", error }, claimSpecFirst?.id);
    }
    return report(undefined, claimSpecFirst?.id);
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
      lastPollFailure: this.pollFailure,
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
   * The cards the board must say where they went once they no longer qualify: the running cards, and the delegated
   * specs of those that are sub-cards, since such a spec is one switch for all its work.
   */
  private runningCardsAndTheirSpecs(): CardId[] {
    const ids = new Set<CardId>(this.running.keys());
    for (const job of this.running.values()) if (job.card.parent?.delegated) ids.add(job.card.parent.id);
    return [...ids];
  }

  /**
   * Stops every agent whose card no longer qualifies in its claim state, saying why: where the card went (and why the
   * board ignores it there), or that it is no longer delegated. A sub-card's agent also stops when its delegated spec
   * leaves that claim state, or stops being delegated there: the sub-card is left in place, and the next tick turns it
   * into a stale claim.
   */
  private cancelMovedCards({ cards, ignored, departed }: CardListing): void {
    const qualifying = new Map<string, Card | IgnoredCard>([...cards, ...ignored].map((card) => [card.id, card]));
    const departedById = new Map(departed.map((card) => [card.id, card]));
    const asListed = (cardId: CardId) => qualifying.get(cardId) ?? departedById.get(cardId);
    for (const [cardId, job] of this.running) {
      if (job.finishing || job.controller.signal.aborted) continue;
      if (qualifying.get(cardId)?.state !== job.rule.claim) {
        const subject = job.card.hasSubCards ? specLabel(job.card) : "card";
        job.controller.abort(new Error(this.whyStopped(asListed(cardId), job.rule, subject)));
        continue;
      }
      // The spec as read at the sub-card's claim: only a delegated one, which that claim moved to its claim state, is
      // the dispatcher's to stop. A spec that is not delegated is invisible, wherever it goes.
      const spec = job.card.parent;
      if (!spec?.delegated) continue;
      if (qualifying.get(spec.id)?.state === job.rule.claim) continue;
      job.controller.abort(new Error(this.whyStopped(asListed(spec.id), job.rule, specLabel(spec))));
    }
  }

  /**
   * Why a running agent stops, from its card or its spec as the board lists it now (`undefined`: the board lost it).
   * A spec is named, so that a sub-card's comment says which move stopped it.
   */
  private whyStopped(card: Card | IgnoredCard | undefined, rule: Rule, subject: string): string {
    if (card === undefined) return `${subject} left the states the dispatcher watches`;
    if (card.state !== rule.claim) {
      const why = "reason" in card ? ` (ignored: ${card.reason})` : "";
      return `${subject} was moved to "${card.state}"${why}`;
    }
    if (!card.delegated) return `${subject} in "${card.state}" is no longer delegated to agents`;
    return `${subject} in "${card.state}" no longer qualifies for the dispatcher`;
  }

  /**
   * Claims a spec, from its trigger state or when one of its sub-cards is claimed: moves it to its claim state and
   * announces it, without ownership markers and without a builder. No agent is handed a spec, so there is no
   * assignee and no Driver to set.
   */
  private async claimSpec(card: Pick<Card, "id" | "key">, rule: Rule): Promise<void> {
    await this.board.moveCard(card.id, rule.claim);
    this.specsClaimedHere.add(card.id);
    try {
      await this.board.comment(card.id, formatSpecStarted(card, rule.claim), rule.role);
    } catch (error) {
      // Like the ownership markers, the announcement must not lose the claim.
      this.log.warn(`${card.key}: could not announce the spec: ${describe(error)}`);
    }
    this.log.info(`${card.key}: spec -> "${rule.claim}" (no builder)`);
  }

  /** Moves a spec with nothing left to deliver to the done state and says why: no closing run, no pull request. */
  private async finishSpec(card: Card, rule: Rule): Promise<void> {
    const { doneState } = this.config;
    await this.board.moveCard(card.id, doneState);
    try {
      await this.board.comment(card.id, formatSpecDone(card, doneState), rule.role);
    } catch (error) {
      // The spec is done either way: a lost comment must not leave it to be finished again.
      this.log.warn(`${card.key}: could not announce the spec is done: ${describe(error)}`);
    }
    this.log.info(`${card.key}: spec -> "${doneState}" (nothing left to deliver)`);
  }

  /**
   * Starts closing the spec with its reviewer run: it reviews the whole spec on the integration branch, fetched now,
   * against the fetched base, and is recorded as a run of the spec with the reviewer role. Closing takes a slot like
   * any run and keeps it through the integrator; a failed fetch leaves the spec in its claim state for the next tick.
   */
  private async startClosing(card: Card, rule: Rule, integration: IntegrationBranches): Promise<void> {
    const reviewer = closingReviewerRule(rule);
    const name = integrationBranchOf(card);
    // The reviewer starts from the integration branch as it is now, and diffs it against the base fetched this tick.
    const fetched = await integration.refresh(name);
    const job: RunningJob = {
      card,
      rule: reviewer,
      target: "local",
      branch: name,
      base: fetched,
      integrationBranch: name,
      controller: new AbortController(),
      finishing: false,
      done: Promise.resolve(),
    };
    this.running.set(card.id, job);
    job.run = await this.openRun(job);
    await this.record(job, "claim", `Closing the spec: reviewing its whole diff against ${this.base.ref}`);
    try {
      await this.commentOnRun(job, formatClosingStarted(), '"Closing started"');
    } catch (error) {
      this.log.warn(`${card.key}: could not announce closing: ${describe(error)}`);
    }
    this.log.info(`${card.key}: closing -> ${reviewer.role} agent (${reviewer.harness}, local sandbox)`);
    job.done = this.drive(job, "closing", rule);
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
    // Its interrupted run was closed at startup: no run holds the card any more.
    await this.release(card);
  }

  /** The link to the card's latest run, or nothing without a dashboard URL or a recorded run. */
  private async latestRunLink(card: Card): Promise<string> {
    if (!this.dashboardUrl) return "";
    let runId: RunId | null;
    try {
      runId = await this.records.latestRunId(card.repository, card.key);
    } catch (error) {
      // Records are for the operator: the comment goes out without its link.
      this.log.warn(`${card.key}: could not find the card's latest run: ${describe(error)}`);
      return "";
    }
    return this.runLink(runId);
  }

  /** What every comment about a run ends with: a link to its page, or nothing without a dashboard URL or a run. */
  private runLink(runId: RunId | null | undefined): string {
    if (!this.dashboardUrl || !runId) return "";
    return `\n\n[Open the run](${this.dashboardUrl.replace(/\/+$/, "")}${runPath(runId)})`;
  }

  private async start(card: Card, rule: Rule, target: SandboxTarget, base: string, landsOn: string | undefined): Promise<void> {
    const job: RunningJob = {
      card,
      rule,
      target,
      branch: branchFor(card.key),
      base,
      integrationBranch: landsOn,
      controller: new AbortController(),
      finishing: false,
      done: Promise.resolve(),
    };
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
    job.run = await this.openRun(job);
    await this.record(job, "claim", `Claimed: "${rule.trigger}" -> "${rule.claim}" (${driver}, ${target} sandbox)`);
    try {
      await this.commentOnRun(job, formatRunStarted(job.run?.id, driver, target), '"Run started"');
    } catch (error) {
      // Like the ownership markers, the announcement must not lose the run.
      this.log.warn(`${card.key}: could not announce the run: ${describe(error)}`);
    }
    this.log.info(`${card.key}: "${rule.trigger}" -> ${rule.role} agent (${rule.harness}, ${target} sandbox)`);
    job.done = this.drive(job, landsOn === undefined ? "card" : "sub-card", rule);
  }

  private async openRun({ card, rule, target, branch }: Pick<RunningJob, "card" | "rule" | "target" | "branch">): Promise<RunHandle | undefined> {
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
        branch,
      });
    } catch (error) {
      // Records are for the operator; a failed write must not lose the run.
      this.log.warn(`${card.key}: could not record the run: ${describe(error)}`);
      return undefined;
    }
  }

  /**
   * Drives a started run to its ending, in its slot: the events its decider decides are carried out here, and what
   * the agent, git, the publisher or the board answered goes back to it, until the run has ended on its card.
   */
  private async drive(job: RunningJob, flow: RunFlow, rule: Rule): Promise<void> {
    const { initialState, decide, evolve } = runDecider({
      flow,
      rule,
      doneState: this.config.doneState,
      branch: job.branch,
      integrationBranch: job.integrationBranch,
    });
    let state = initialState();
    let command: RunCommand | undefined = { type: "Begin" };
    try {
      while (command) {
        const events = decide(command, state);
        state = events.reduce(evolve, state);
        command = await this.carryOutRun(job, rule, events);
      }
    } finally {
      await this.release(job.card);
      this.running.delete(job.card.id);
    }
  }

  /** Frees a card whose run is closed: the ownership markers say only that a run holds it now. A failure is only logged. */
  private async release(card: Card): Promise<void> {
    if (!this.board.release) return;
    try {
      await this.board.release(card.id);
    } catch (error) {
      this.log.warn(`${card.key}: could not release the card: ${describe(error)}`);
    }
  }

  /**
   * Carries out a run's events and returns what the world answered as the next command. Never throws, and stops the
   * run when the board refuses its ending: the card stays in its claim state, and a later tick turns it into a stale
   * claim.
   */
  private async carryOutRun(job: RunningJob, rule: Rule, events: RunEvent[]): Promise<RunCommand | undefined> {
    const { card } = job;
    let next: RunCommand | undefined;
    for (const event of events) {
      switch (event.type) {
        case "AgentRunRequested":
          next = await this.runAgent(job, event.stage);
          break;
        case "AgentReported":
          await this.record(job, "outcome", `${event.who} reported ${event.outcome.status}`);
          break;
        case "AgentStopped":
          this.log.info(`${card.key}: ${event.summary} (${job.rule.role})`);
          await this.record(job, "cancel", event.summary);
          break;
        case "AgentFailed":
          this.log.error(`${card.key}: ${event.summary} (${job.rule.role})`);
          await this.record(job, "outcome", event.summary);
          break;
        case "LandingRequested":
          next = { type: "ReportLanding", outcome: event.outcome, result: await this.land(job, event.outcome.branch) };
          break;
        case "Landed":
          await this.record(job, "publish", `Landed ${event.commits.length} commit(s) on ${job.integrationBranch}`);
          break;
        case "IntegrationFailed":
        case "PublishFailed":
          this.log.error(`${card.key}: ${job.rule.role} ${event.summary}`);
          await this.record(job, "publish", event.summary);
          break;
        case "IntegratorStarted":
          await this.closeRun(job, event.handedOver);
          await this.startIntegrator(job);
          break;
        case "ClosingIntegratorStarted":
          await this.startClosingIntegrator(job, rule);
          break;
        case "ClosePushRequested":
          next = { type: "ReportClosePush", outcome: event.outcome, result: await this.closePush(job) };
          break;
        case "LeaseRejected":
          this.log.warn(`${card.key}: closing lease rejected, restarting the integrator (${event.attempt}/${event.of})`);
          break;
        case "ClosePushFailed":
          await this.record(job, "publish", event.summary);
          break;
        case "PublishRequested":
          next = { type: "ReportPublish", outcome: event.outcome, result: await this.publish(card, event.outcome) };
          break;
        case "Published":
          await this.record(job, "publish", `Published ${event.url}`);
          break;
        case "RunEnded":
          if (!(await this.endRun(job, event.ending))) return undefined;
          break;
      }
    }
    return next;
  }

  /** Runs the stage's agent to completion: a human move stops it until it returns. */
  private async runAgent(job: RunningJob, stage: RunStage): Promise<RunCommand> {
    const { card, rule, target, branch, run } = job;
    const { signal } = job.controller;
    job.finishing = false;
    try {
      const { base, promptArgs } = await this.prepare(job, stage);
      const outcome = await this.runner.run({ card, rule, target, branch, base, run, promptArgs }, signal);
      job.finishing = true;
      return { type: "ReportAgentRun", result: { status: "reported", outcome } };
    } catch (error) {
      job.finishing = true;
      return { type: "ReportAgentRun", result: { status: "ended", aborted: signal.aborted, cause: signal.aborted ? signal.reason : error } };
    }
  }

  /** Where a stage's agent starts from, and the values its prompt names; a failure here fails the agent's run. */
  private async prepare(job: RunningJob, stage: RunStage): Promise<{ base: string; promptArgs: Record<string, string> }> {
    switch (stage) {
      // Sandcastle's TARGET_BRANCH is the host's checked-out branch: the run's own base is passed instead.
      case "agent":
        return { base: job.base, promptArgs: { BASE_BRANCH: job.base } };
      case "integrator": {
        const { name } = this.integrationOf(job);
        return { base: `origin/${name}`, promptArgs: { INTEGRATION_BRANCH: name } };
      }
      // The reviewer diffs the whole spec against the base, not against the integration branch it forks from.
      case "closing reviewer":
        await this.integrationOf(job).integration.reset(job.branch);
        return { base: job.base, promptArgs: { BASE_BRANCH: this.base.ref } };
      // The pre-run tip this attempt works from (the reviewer's landed commits included) and the lease expects at close.
      case "closing integrator": {
        const { integration, name } = this.integrationOf(job);
        const fetched = await integration.refresh(name);
        await integration.reset(name);
        return { base: fetched, promptArgs: { BASE_BRANCH: this.base.ref } };
      }
    }
  }

  /** The integration branch the run lands on; a run without one was never started on an integration branch. */
  private integrationOf(job: RunningJob): { integration: IntegrationBranches; name: string } {
    if (this.integration === undefined || job.integrationBranch === undefined) {
      throw new Error(`${job.card.key} has no integration branch to land on`);
    }
    return { integration: this.integration, name: job.integrationBranch };
  }

  private async land(job: RunningJob, branch: string): Promise<Extract<RunCommand, { type: "ReportLanding" }>["result"]> {
    try {
      const { integration, name } = this.integrationOf(job);
      return await integration.land(name, branch);
    } catch (error) {
      return { status: "failed", error };
    }
  }

  private async closePush(job: RunningJob): Promise<Extract<RunCommand, { type: "ReportClosePush" }>["result"]> {
    try {
      const { integration, name } = this.integrationOf(job);
      return await integration.close(name);
    } catch (error) {
      return { status: "failed", error };
    }
  }

  /** Publishes the run's work; a board that publishes nothing opens no pull request. */
  private async publish(card: Card, outcome: AgentOutcome): Promise<Extract<RunCommand, { type: "ReportPublish" }>["result"]> {
    try {
      return { status: "published", url: (await this.publisher?.publish(card, outcome))?.url ?? null };
    } catch (error) {
      return { status: "failed", error };
    }
  }

  /**
   * An integrator continues the run's work in the same slot, on the same card, unmoved. It opens its own run (the
   * card's run number keeps counting) and works the run's branch against the integration branch.
   */
  private async startIntegrator(job: RunningJob): Promise<void> {
    const { card, target, branch } = job;
    const integrator = subCardIntegratorRule(job.rule);
    job.run = await this.openRun({ card, rule: integrator, target, branch });
    // From here the run (and its comments) are the integrator's, still in the same slot and on the same card.
    job.rule = integrator;
    const driver = `${integrator.model}@${integrator.harness}`;
    await this.record(job, "claim", `Integrating \`${branch}\` onto \`${job.integrationBranch}\``);
    try {
      await this.commentOnRun(job, formatRunStarted(job.run?.id, driver, target), '"Run started"');
    } catch (error) {
      // Like the ownership markers, the announcement must not lose the run.
      this.log.warn(`${card.key}: could not announce the run: ${describe(error)}`);
    }
    this.log.info(`${card.key}: integrating \`${branch}\` onto \`${job.integrationBranch}\` (${integrator.role} agent)`);
  }

  /** The closing integrator is the spec's next run: its own record, and stoppable again like any running agent. */
  private async startClosingIntegrator(job: RunningJob, specRule: Rule): Promise<void> {
    job.rule = closingIntegratorRule(specRule);
    job.run = await this.openRun(job);
    await this.record(job, "claim", `Closing the spec: integrating the branch onto ${this.base.ref}`);
    this.log.info(`${job.card.key}: closing -> ${job.rule.role} agent (${job.rule.harness}, local sandbox)`);
  }

  /**
   * Ends a run on its card as decided: its last comment and its move. Its closing is recorded even when the board
   * refuses, which ends the run there. False when the board refused.
   */
  private async endRun(job: RunningJob, { closing, comment, label, next }: RunEnding): Promise<boolean> {
    try {
      await this.commentOnRun(job, comment, label);
      if (closing.outcome === "done") await this.attribute(job);
      if (next !== undefined) {
        await this.moveRun(job, next);
        this.log.info(`${job.card.key}: ${job.rule.role} ${closing.outcome} -> "${next}"`);
      }
      return true;
    } catch (error) {
      // The card stays in its claim state; a later tick turns it into a stale claim.
      this.log.error(`${job.card.key}: could not update the card: ${describe(error)}`);
      return false;
    } finally {
      await this.closeRun(job, closing);
    }
  }

  /** Writes the Attribution of the run's role; cosmetic, so a failure is only logged. */
  private async attribute(job: RunningJob): Promise<void> {
    if (!this.board.attribute) return;
    const { card, rule } = job;
    const driver = `${rule.model}@${rule.harness}`;
    try {
      await this.board.attribute(card.id, rule.role, driver);
      await this.record(job, "comment", `Attributed ${rule.role} work to ${driver}`);
    } catch (error) {
      this.log.warn(`${card.key}: could not attribute the ${rule.role} work: ${describe(error)}`);
    }
  }

  /** Comments on the run's card, ending with the run link when a dashboard URL is set, and records it. */
  private async commentOnRun(job: RunningJob, markdown: string, label: string): Promise<void> {
    await this.board.comment(job.card.id, `${markdown}${this.runLink(job.run?.id)}`, job.rule.role);
    await this.record(job, "comment", `Posted ${label}`);
  }

  private async moveRun(job: RunningJob, state: string): Promise<void> {
    await this.board.moveCard(job.card.id, state);
    await this.record(job, "move", `Moved to "${state}"`);
  }

  /** Appends a dispatcher event to the run's timeline. Records are for the operator: a failed write is only logged. */
  private async record(job: RunningJob, kind: NewEvent["kind"], text: string): Promise<void> {
    try {
      await job.run?.append({ source: "dispatcher", kind, text });
    } catch (error) {
      this.log.warn(`${job.card.key}: could not record a ${kind} event: ${describe(error)}`);
    }
  }

  private async closeRun(job: RunningJob, closing: RunClosing): Promise<void> {
    try {
      await job.run?.close(closing);
    } catch (error) {
      this.log.warn(`${job.card.key}: could not record the run outcome: ${describe(error)}`);
    }
  }
}

/** Without a recorded run (the records failed), the announcement still names the driver and the target. */
function formatRunStarted(runId: RunId | undefined, driver: string, target: SandboxTarget): string {
  const lines = [runId ? `**Run started:** \`${runId}\`` : "**Run started**", `**Driver:** \`${driver}\``, `**Sandbox:** ${target}`];
  return lines.join("\n");
}

/** A spec's claim names no driver and no sandbox: no agent is handed a spec, so there is nothing to announce but it started. */
function formatSpecStarted(card: Pick<Card, "key">, claim: string): string {
  return `**Spec started:** \`${card.key}\` -> \`${claim}\`\nThis card has sub-cards and is never built as a unit; its sub-cards carry the work.`;
}

/** A spec with nothing left to deliver ends without a pull request of its own: its sub-cards carried theirs. */
function formatSpecDone(card: Pick<Card, "key">, doneState: string): string {
  return (
    `**Spec done:** \`${card.key}\` -> \`${doneState}\`\n` +
    "Every sub-card is done and nothing is left to deliver: its sub-cards were delivered through their own pull requests."
  );
}

/** Closing announces what it is about to do, in a "Run started"-like comment from its first run, the reviewer's. */
function formatClosingStarted(): string {
  return "**Closing started:** reviewing the whole spec, integrating the branch onto the base, then opening the spec's pull request.";
}

/** The closing reviewer shares the spec's rule, under its own role and closing prompt, running on the local sandbox. */
function closingReviewerRule(rule: Rule): Rule {
  return { ...rule, role: "reviewer", promptFile: promptPath("reviewer") };
}

/** The closing integrator shares the spec's rule, under its own role and prompt, running on the local sandbox. */
function closingIntegratorRule(rule: Rule): Rule {
  return { ...rule, role: "integrator", promptFile: promptPath("integrator") };
}

/** A role's prompt, in this package's `prompts/` directory. */
function promptPath(name: string): string {
  return fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));
}

/** The sub-card integrator keeps a sub-card's rule, under its own role and a prompt that resolves against the integration branch. */
function subCardIntegratorRule(rule: Rule): Rule {
  return { ...rule, role: "integrator", promptFile: promptPath("integrator-sub-card") };
}

/** How a stop comment names a spec: by its key, so that a sub-card's comment says which move stopped it. */
function specLabel(spec: Pick<Card, "key">): string {
  return `spec \`${spec.key}\``;
}

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
