import { fileURLToPath } from "node:url";
import {
  type BoardId,
  type CardKey,
  type CardVerdict,
  type DispatcherStatus,
  type IgnoredReason,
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
import type { Board, Card, CardId, CardListing, IgnoredCard, Parent } from "./board.ts";
import type { DispatcherConfig, Rule, SandboxTarget } from "./rules.ts";

/** The ignored reasons only the dispatcher can judge: the board knows nothing of them. */
const UNSUPPORTED_TARGET = "sandbox target not supported by the rule's harness" satisfies IgnoredReason;
const OPEN_BLOCKER = "open blocker" satisfies IgnoredReason;
const NESTED_SPEC = "nested spec" satisfies IgnoredReason;
const SPEC_WITHOUT_AUTOPILOT = "spec without autopilot" satisfies IgnoredReason;
const PUBLISHING_DISABLED = "publishing disabled" satisfies IgnoredReason;

/**
 * Where a running agent's activity goes: its run's timeline (agent events), the values to redact from it, and,
 * inside the run's directory, the file Sandcastle logs to and the directory its transcript is captured into.
 */
export type RunSink = Pick<RunHandle, "append" | "addSecrets" | "sandcastleLog" | "transcriptDir">;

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

/** How many closing integrator attempts run before a spec is blocked, when the integration branch keeps moving. */
const CLOSING_ATTEMPTS = 3;

/** How many integrator runs resolve one sub-card's integration before it is blocked (ADR 0009). */
const MAX_INTEGRATOR_RUNS = 3;

/** How a run ends on its card, decided before the board is touched: its closing, its last comment and where it goes. */
type RunEnding = {
  closing: RunClosing;
  comment: string;
  label: string;
  next: string;
  /** False when the card was already moved by a human (a stopped run): never override where the card went. */
  move?: boolean;
};

/** A started run: its card as claimed, whose key and title name the run in the dispatcher status. */
type RunningJob = Omit<AgentJob, "run"> & {
  controller: AbortController;
  /** Set once the run is over, so the dispatcher's own state changes are not mistaken for a human move. */
  finishing: boolean;
  /** Set once a sub-card's spec was seen delegated in its claim state: only then can it stop being delegated. */
  specSeenDelegated?: boolean;
  /**
   * The integration branch a sub-card under autopilot lands on, fixed at its claim and kept until its run ends: absent
   * for any other card, which is published like a standalone card.
   */
  landsOn?: string;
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
  private readonly ruleByTrigger: Map<string, Rule>;
  private readonly ruleByClaim: Map<string, Rule>;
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
        running: this.runningCardsAndTheirSpecs(),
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

    // Shared by every start of this tick and every finished spec it weighs, and only made when one happens: an idle
    // tick never reaches the remote.
    let baseRefreshed: Promise<void> | undefined;
    const refreshBaseOnce = () => (baseRefreshed ??= this.refreshBase());
    // The specs this tick moved to their claim state: the listing still shows them where they were.
    const claimedSpecs = new Set<CardId>();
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
          if (!card.hasSubCards) {
            await this.staleClaim(card, claimedBy);
            continue;
          }
          // A spec in its claim state is reconciled every tick: with autopilot its frontier is promoted, it stays
          // live while any sub-card is not done, and once every sub-card is done and no closing run is alive, it moves
          // to Done when nothing is left to deliver, or closing starts. Unless, with work to deliver, the spec's latest
          // closing run was interrupted: then it is a stale claim, moved to Blocked.
          try {
            await this.reconcileSpec(card, claimedBy, refreshBaseOnce);
          } catch (error) {
            this.log.error(`${card.key}: ${describe(error)}`);
          }
          continue;
        }
        const rule = this.ruleByTrigger.get(card.state);
        if (!rule) continue;
        // Judged after the board's own conditions: a card in a trigger state whose blocker is not the board's done
        // state is an ignored card, and is claimed on the first tick after its last blocker reaches that state.
        if (this.hasOpenBlocker(card)) {
          ignored.push(verdictOn(card, "ignored", { reason: OPEN_BLOCKER }));
          continue;
        }
        // The structure the board reports, judged here in one place: a sub-card with sub-cards is a nested spec,
        // a spec in a trigger state without autopilot waits for a human to switch it on, and a spec or sub-card
        // whose repository does not publish can never land its work.
        if (card.parent !== undefined && card.hasSubCards) {
          ignored.push(verdictOn(card, "ignored", { reason: NESTED_SPEC }));
          continue;
        }
        if (card.hasSubCards && !card.autopilot) {
          ignored.push(verdictOn(card, "ignored", { reason: SPEC_WITHOUT_AUTOPILOT }));
          continue;
        }
        // A sub-card's mode is fixed here, at its claim, by whether its spec carries autopilot now (ADR 0009): under
        // autopilot it lands on its spec's integration branch, otherwise it is published like a standalone card.
        const landsOn = card.parent !== undefined && underAutopilot(card.parent) ? integrationBranchOf(card.parent) : undefined;
        if ((card.hasSubCards || landsOn !== undefined) && (this.publisher === undefined || this.integration === undefined)) {
          ignored.push(verdictOn(card, "ignored", { reason: PUBLISHING_DISABLED }));
          continue;
        }
        if (card.hasSubCards) {
          // A spec with autopilot is claimed into its claim state: no ownership markers, no builder, a comment.
          try {
            await this.claimSpec(card, rule);
          } catch (error) {
            waiting.push(verdictOn(card, "waiting", { reason: `claim failed: ${firstLine(describe(error))}` }));
            throw error;
          }
          continue;
        }
        const { target } = card;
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
          await refreshBaseOnce();
        } catch (error) {
          // A failed refresh leaves the card in its trigger state: no agent ever starts on stale code.
          waiting.push(verdictOn(card, "waiting", { reason: "base fetch failing" }));
          throw error;
        }
        // A sub-card under autopilot reaches here only on a publishing repository: it forks from its spec's
        // integration branch, created when missing and fetched now. Without autopilot it forks from the base like a
        // standalone card. Either way its spec is claimed first, so a failure leaves it waiting.
        let base = this.base.ref;
        if (landsOn !== undefined && this.integration !== undefined) {
          try {
            await this.integration.ensure(landsOn);
            base = await this.integration.refresh(landsOn);
          } catch (error) {
            // The integration branch is the sub-card's fetched base (ADR 0009): it waits as any card on a failing fetch.
            waiting.push(verdictOn(card, "waiting", { reason: "base fetch failing" }));
            throw error;
          }
        }
        if (card.parent !== undefined && card.parent.state !== rule.claim && !claimedSpecs.has(card.parent.id)) {
          try {
            await this.claimSpec(card.parent, rule);
            claimedSpecs.add(card.parent.id);
          } catch (error) {
            waiting.push(verdictOn(card, "waiting", { reason: `claim failed: ${firstLine(describe(error))}` }));
            throw error;
          }
        }
        try {
          await this.start(card, rule, target, base, landsOn);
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
      await this.base.refresh();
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
   * The cards the board must say where they went once they no longer qualify: the running cards, and the specs of
   * those that are sub-cards, since a spec is one switch for all its work.
   */
  private runningCardsAndTheirSpecs(): CardId[] {
    const ids = new Set<CardId>(this.running.keys());
    for (const job of this.running.values()) if (job.card.parent !== undefined) ids.add(job.card.parent.id);
    return [...ids];
  }

  /**
   * Stops every agent whose card no longer qualifies in its claim state, saying why: where the card went (and why the
   * board ignores it there), or that it is no longer delegated. A sub-card's agent also stops when its spec leaves that
   * claim state, or stops being delegated there: the sub-card is left in place, and the next tick turns it into a stale
   * claim.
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
      const spec = job.card.parent;
      if (spec === undefined) continue;
      if (qualifying.get(spec.id)?.state === job.rule.claim) {
        job.specSeenDelegated = true;
        continue;
      }
      // A sub-card's claim moves its spec to the claim state, delegated or not: a spec never seen delegated there
      // cannot stop being delegated, and only leaving the claim state stops its sub-cards.
      if (asListed(spec.id)?.state === job.rule.claim && !job.specSeenDelegated) continue;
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

  /**
   * Reconciles a spec in its claim state, once per tick. While it carries autopilot its frontier is promoted, and
   * removing the label only stops the promotion: running sub-cards finish. While any sub-card is not done the spec
   * stays live, never a stale claim. Once every sub-card is done, what the spec still has to deliver decides how it
   * ends, not its mode, which may have changed along the way. With nothing to deliver (every slice reached the base
   * through its own pull request, or the repository does not publish) it moves to the done state. With undelivered
   * work, closing starts unless the spec's latest closing run was interrupted: a restart never resumes closing on its
   * own, so the spec is a stale claim, moved to Blocked (ADR 0002). Once this process has claimed the spec again, that
   * interrupted run predates the human's move and closing restarts. A closing run already alive was skipped by the
   * tick's running-cards check.
   */
  private async reconcileSpec(card: Card, rule: Rule, refreshBase: () => Promise<void>): Promise<void> {
    const subCards = await this.board.subCards(card.id);
    if (card.autopilot) await this.promoteFrontier(subCards, rule.trigger);
    if (subCards.length === 0) {
      // The board said the card has sub-cards, then read none: an empty read must never finish the spec.
      this.log.warn(`${card.key}: the board lists no sub-card for this spec, leaving it in "${card.state}"`);
      return;
    }
    if (subCards.some((sub) => sub.state !== this.config.doneState)) return;
    const integration = this.publisher ? this.integration : undefined;
    if (!integration || !(await this.holdsUndelivered(card, integration, refreshBase))) {
      await this.finishSpec(card, rule);
      return;
    }
    const latest = await this.records.latestRun(card.repository, card.key);
    if (latest?.outcome === "interrupted" && !this.specsClaimedHere.has(card.id)) {
      await this.staleClaim(card, rule);
      return;
    }
    if (this.running.size >= this.config.maxConcurrent) return; // waits for a slot like any run
    await this.startClosing(card, rule, integration);
  }

  /** Whether the spec's integration branch holds commits the base does not, both fetched this tick. */
  private async holdsUndelivered(card: Card, integration: IntegrationBranches, refreshBase: () => Promise<void>): Promise<boolean> {
    await refreshBase();
    return integration.undelivered(integrationBranchOf(card));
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
   * Autopilot chains a spec: every delegated sub-card that waits in the backlog state, has no open
   * blocker and is not a nested spec is moved to the spec rule's trigger state, where the usual path picks it up on a later
   * tick, within the slots. Any other sub-card is never touched: a `Blocked`, `In review` or `Done` one is never re-run,
   * one that is not delegated is left to humans. One sub-card the board refuses to move does not hold back the others.
   */
  private async promoteFrontier(subCards: Card[], trigger: string): Promise<void> {
    const { backlogState } = this.config;
    const frontier = subCards.filter(
      (sub) => sub.state === backlogState && sub.delegated && !this.hasOpenBlocker(sub) && !sub.hasSubCards,
    );
    for (const sub of frontier) {
      try {
        await this.board.moveCard(sub.id, trigger);
        this.log.info(`${sub.key}: autopilot "${backlogState}" -> "${trigger}"`);
      } catch (error) {
        this.log.error(`${sub.key}: could not promote the sub-card: ${describe(error)}`);
      }
    }
  }

  /** A blocker is open until it reaches the board's done state; a card with one never starts. */
  private hasOpenBlocker(card: Card): boolean {
    return card.blockedBy.some((blocker) => blocker.state !== this.config.doneState);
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
    job.done = this.executeClosing(job, rule, integration);
  }

  /**
   * Closing is a chain of runs on the spec, in one slot: the reviewer, whose commits are landed on the integration
   * branch first, then the integrator, which brings the branch, review fixes included, up to date with the base.
   */
  private async executeClosing(job: RunningJob, specRule: Rule, integration: IntegrationBranches): Promise<void> {
    try {
      if (!(await this.reviewAndLand(job, integration))) return;
      // The integrator is the spec's next run: its own record, and stoppable again like any running agent.
      job.rule = closingIntegratorRule(specRule);
      job.finishing = false;
      job.run = await this.openRun(job);
      await this.record(job, "claim", `Closing the spec: integrating the branch onto ${this.base.ref}`);
      this.log.info(`${job.card.key}: closing -> ${job.rule.role} agent (${job.rule.harness}, local sandbox)`);
      await this.integrateAndPublish(job, integration);
    } finally {
      this.running.delete(job.card.id);
    }
  }

  /**
   * Runs the closing reviewer to completion, then lands its commits on the integration branch as a sub-card's are,
   * with an integrator on conflict. True once they are landed: closing goes on. A reviewer `blocked` or crash, or a
   * landing that fails, moves the spec to Blocked; a stop leaves it where the human moved it.
   */
  private async reviewAndLand(job: RunningJob, integration: IntegrationBranches): Promise<boolean> {
    const { card, rule, target, branch, base, run } = job;
    let closing: RunClosing | undefined;
    try {
      let outcome: AgentOutcome;
      try {
        await integration.reset(branch);
        // The reviewer diffs the whole spec against the base, not against the integration branch it forks from.
        const promptArgs = { BASE_BRANCH: this.base.ref };
        outcome = await this.runner.run({ card, rule, target, branch, base, run, promptArgs }, job.controller.signal);
      } catch (error) {
        job.finishing = true;
        const ended = endedWithoutReport(job.controller.signal, error, "Closing reviewer");
        closing = ended;
        await this.reportFailure(job, ended);
        return false;
      }
      job.finishing = true;
      await this.record(job, "outcome", `Closing reviewer reported ${outcome.status}`);
      if (outcome.status === "blocked") {
        closing = { outcome: "blocked", ...reportOf(outcome) };
        await this.commentOnRun(job, formatOutcome(outcome), "the agent's report");
        await this.moveRun(job, rule.failure);
        return false;
      }
      const landed = await this.integrate(job, integration, outcome, integrationBranchOf(card));
      closing = landed.closing;
      await this.commentOnRun(job, landed.comment, landed.label);
      if (landed.closing.outcome === "done") {
        this.log.info(`${card.key}: closing ${rule.role} done, landed on ${integrationBranchOf(card)}`);
        return true;
      }
      if (landed.move !== false) await this.moveRun(job, landed.next);
      return false;
    } catch (boardError) {
      // The card stays in its claim state; a later tick turns it into a stale claim.
      this.log.error(`${card.key}: could not update the card: ${describe(boardError)}`);
      return false;
    } finally {
      if (closing) await this.closeRun(job, closing);
    }
  }

  /**
   * Runs the closing integrator to completion: each attempt works the integration branch, then the host closes it
   * with a lease push and opens the spec's pull request. A rejected lease restarts the integrator from the new tip,
   * within a bound; an integrator `blocked` or crash, or a push or publish failure, moves the spec to Blocked.
   */
  private async integrateAndPublish(job: RunningJob, integration: IntegrationBranches): Promise<void> {
    const { card, rule, target, branch, run } = job;
    const name = integrationBranchOf(card);
    let closing: RunClosing | undefined;
    try {
      for (let attempt = 0; attempt < CLOSING_ATTEMPTS; attempt++) {
        let outcome: AgentOutcome;
        try {
          // The pre-run tip this attempt works from (the reviewer's landed commits included) and the lease expects at close.
          const fetched = await integration.refresh(name);
          await integration.reset(name);
          const promptArgs = { BASE_BRANCH: this.base.ref };
          outcome = await this.runner.run({ card, rule, target, branch, base: fetched, run, promptArgs }, job.controller.signal);
        } catch (error) {
          job.finishing = true;
          const ended = endedWithoutReport(job.controller.signal, error, "Closing integrator");
          closing = ended;
          await this.reportFailure(job, ended);
          return;
        }
        job.finishing = true;
        await this.record(job, "outcome", `Closing integrator reported ${outcome.status}`);
        if (outcome.status === "blocked") {
          closing = { outcome: "blocked", branch, commits: outcome.commits, summary: outcome.summary };
          await this.commentOnRun(job, formatOutcome(outcome), "the agent's report");
          await this.moveRun(job, rule.failure);
          return;
        }
        let closed: Closing;
        try {
          closed = await integration.close(name);
        } catch (error) {
          const failed = `Closing push failed: ${describe(error)}`;
          closing = { outcome: "failed", branch, summary: failed };
          await this.record(job, "publish", failed);
          await this.commentOnRun(job, failed, '"Closing failed"');
          await this.moveRun(job, rule.failure);
          return;
        }
        if (closed.status === "lease-rejected") {
          // Someone pushed to the branch while the integrator ran: restart it from the new tip, within the bound.
          this.log.warn(`${card.key}: closing lease rejected, restarting the integrator (${attempt + 1}/${CLOSING_ATTEMPTS})`);
          continue;
        }
        let prUrl: string | null = null;
        if (this.publisher) {
          try {
            prUrl = (await this.publisher.publish(card, outcome))?.url ?? null;
          } catch (error) {
            const failed = `Publishing failed: ${describe(error)}`;
            closing = { outcome: "failed", ...outcome, summary: failed };
            await this.record(job, "publish", failed);
            await this.commentOnRun(job, failed, '"Publishing failed"');
            await this.moveRun(job, rule.failure);
            return;
          }
          if (prUrl) await this.record(job, "publish", `Published ${prUrl}`);
        }
        closing = { outcome: "done", ...outcome, pullRequestUrl: prUrl ?? undefined };
        await this.commentOnRun(job, formatOutcome(outcome, { pullRequestUrl: prUrl }), "the agent's report");
        await this.moveRun(job, rule.success);
        this.log.info(`${card.key}: closing ${rule.role} ${outcome.status} -> "${rule.success}"`);
        return;
      }
      const failed = `Closing failed: the integration branch ${name} kept moving under ${CLOSING_ATTEMPTS} integrator runs`;
      closing = { outcome: "failed", branch, summary: failed };
      await this.commentOnRun(job, failed, '"Closing failed"');
      await this.moveRun(job, rule.failure);
    } catch (boardError) {
      // The card stays in its claim state; a later tick turns it into a stale claim.
      this.log.error(`${card.key}: could not update the card: ${describe(boardError)}`);
    } finally {
      if (closing) await this.closeRun(job, closing);
    }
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
      landsOn,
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
    job.done = this.execute(job);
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

  private async execute(job: RunningJob): Promise<void> {
    const { card, rule, target, branch, base, run } = job;
    // Decided before the board is updated, so the run closes with its outcome even when the board refuses.
    let closing: RunClosing | undefined;
    try {
      let outcome: AgentOutcome;
      try {
        // Sandcastle's TARGET_BRANCH is the host's checked-out branch: the run's own base is passed instead.
        const promptArgs = { BASE_BRANCH: base };
        outcome = await this.runner.run({ card, rule, target, branch, base, run, promptArgs }, job.controller.signal);
      } catch (error) {
        job.finishing = true;
        const ended = endedWithoutReport(job.controller.signal, error, "Agent");
        closing = ended;
        await this.reportFailure(job, ended);
        return;
      }
      job.finishing = true;
      await this.record(job, "outcome", `Agent reported ${outcome.status}`);
      const report = { branch: outcome.branch, commits: outcome.commits, summary: outcome.summary };
      const success = outcome.status === "done";
      const integration = this.integration;
      if (success && job.landsOn !== undefined && integration !== undefined) {
        // A sub-card under autopilot is integrated, not published: its spec gets the only pull request. A conflicting
        // landing starts an integrator on the same card, in the same slot and without moving it, until the branch
        // lands or it is blocked. Any other card, a sub-card without autopilot included, is published below.
        const landed = await this.integrate(job, integration, outcome, job.landsOn);
        closing = landed.closing;
        await this.commentOnRun(job, landed.comment, landed.label);
        if (landed.move !== false) await this.moveRun(job, landed.next);
        this.log.info(`${card.key}: ${rule.role} ${outcome.status} -> "${landed.next}"`);
        return;
      }
      let prUrl: string | null = null;
      if (success && this.publisher) {
        try {
          prUrl = (await this.publisher.publish(card, outcome))?.url ?? null;
        } catch (error) {
          // The agent's work exists on the branch; publishing failed. Never re-run it.
          const failed = `Publishing failed: ${describe(error)}`;
          closing = { outcome: "failed", ...report, summary: failed };
          await this.record(job, "publish", failed);
          await this.commentOnRun(job, failed, '"Publishing failed"');
          await this.moveRun(job, rule.failure);
          this.log.error(`${card.key}: ${rule.role} publishing failed: ${describe(error)}`);
          return;
        }
        if (prUrl) await this.record(job, "publish", `Published ${prUrl}`);
      }
      closing = { outcome: outcome.status, ...report, pullRequestUrl: prUrl ?? undefined };
      const next = success ? rule.success : rule.failure;
      await this.commentOnRun(job, formatOutcome(outcome, { pullRequestUrl: prUrl }), "the agent's report");
      await this.moveRun(job, next);
      this.log.info(`${card.key}: ${rule.role} ${outcome.status} -> "${next}"`);
    } catch (boardError) {
      // The card stays in its claim state; a later tick turns it into a stale claim.
      this.log.error(`${card.key}: could not update the card: ${describe(boardError)}`);
    } finally {
      if (closing) await this.closeRun(job, closing);
      this.running.delete(card.id);
    }
  }

  /**
   * Integrates a done sub-card: lands its branch, and on a conflict hands the branch to integrator runs — in the same
   * slot, the card unmoved — until it lands or the bound is reached. After an integrator's `done` the host lands again;
   * past three integrator runs, or on an integrator `blocked` or crash, the sub-card goes to Blocked (ADR 0009:
   * integrating a sub-card continues its job). Returns how the sub-card's last run ends and where the card goes.
   */
  private async integrate(
    job: RunningJob,
    integration: IntegrationBranches,
    firstOutcome: AgentOutcome,
    integrationBranch: string,
  ): Promise<RunEnding> {
    let outcome = firstOutcome;
    for (let integrators = 0; ; integrators++) {
      const report = reportOf(outcome);
      let landing: Landing;
      try {
        landing = await integration.land(integrationBranch, outcome.branch);
      } catch (error) {
        return this.integrationFailed(job, report, describe(error));
      }
      if (landing.status === "landed") {
        await this.record(job, "publish", `Landed ${landing.commits.length} commit(s) on ${integrationBranch}`);
        const landed = { ...outcome, commits: landing.commits };
        return {
          closing: { outcome: "done", ...report, commits: landing.commits },
          comment: formatOutcome(landed, { integratedInto: integrationBranch }),
          label: "the agent's report",
          next: this.config.doneState,
        };
      }
      if (integrators >= MAX_INTEGRATOR_RUNS) {
        const files = landing.files.map((file) => `\`${file}\``).join(", ");
        return this.integrationFailed(
          job,
          report,
          `rebasing \`${outcome.branch}\` onto \`${integrationBranch}\` still conflicts in ${files} after ${MAX_INTEGRATOR_RUNS} integrator run(s)`,
        );
      }
      // The current run finished its work; an integrator continues it, in the same slot, the card unmoved.
      await this.closeRun(job, { outcome: "done", ...report });
      const next = await this.runIntegrator(job, integrationBranch);
      if ("ending" in next) return next.ending;
      outcome = next.outcome;
    }
  }

  /**
   * Runs an integrator on the sub-card, in the same slot and without moving the card. It opens its own run (the card's
   * run number keeps counting) and works the sub-card's branch against the integration branch. Returns the integrator's
   * outcome to land again, or the sub-card's terminal ending: `blocked` or a crash moves it to Blocked, a stop leaves it
   * where the human moved it.
   */
  private async runIntegrator(
    job: RunningJob,
    integrationBranch: string,
  ): Promise<{ outcome: AgentOutcome } | { ending: RunEnding }> {
    const { card, rule, target, branch } = job;
    const integrator = subCardIntegratorRule(rule);
    job.run = await this.openRun({ card, rule: integrator, target, branch });
    // From here the run (and its comments) are the integrator's, still in the same slot and on the same card.
    job.rule = integrator;
    job.finishing = false; // a human moving the card out of its claim state can still stop the integrator
    const driver = `${integrator.model}@${integrator.harness}`;
    await this.record(job, "claim", `Integrating \`${branch}\` onto \`${integrationBranch}\``);
    try {
      await this.commentOnRun(job, formatRunStarted(job.run?.id, driver, target), '"Run started"');
    } catch (error) {
      // Like the ownership markers, the announcement must not lose the run.
      this.log.warn(`${card.key}: could not announce the run: ${describe(error)}`);
    }
    this.log.info(`${card.key}: integrating \`${branch}\` onto \`${integrationBranch}\` (${integrator.role} agent)`);
    try {
      const outcome = await this.runner.run(
        { card, rule: integrator, target, branch, base: `origin/${integrationBranch}`, run: job.run, promptArgs: { INTEGRATION_BRANCH: integrationBranch } },
        job.controller.signal,
      );
      job.finishing = true;
      await this.record(job, "outcome", `Integrator reported ${outcome.status}`);
      if (outcome.status === "blocked") {
        const blocked = { ...reportOf(outcome), summary: `Integration blocked: ${outcome.summary}` };
        return { ending: { closing: { outcome: "blocked", ...blocked }, comment: blocked.summary, label: '"Integration blocked"', next: rule.failure } };
      }
      return { outcome };
    } catch (error) {
      job.finishing = true;
      const { signal } = job.controller;
      const ended = endedWithoutReport(signal, error, "Integrator");
      return {
        ending: {
          closing: ended,
          comment: ended.outcome === "stopped" ? `${ended.summary}.` : ended.summary,
          label: ended.outcome === "stopped" ? '"Agent stopped"' : '"Agent failed"',
          next: rule.failure,
          move: ended.outcome !== "stopped",
        },
      };
    }
  }

  private async integrationFailed(
    job: RunningJob,
    report: Omit<RunClosing, "outcome">,
    reason: string,
  ): Promise<RunEnding> {
    const failed = `Integration failed: ${reason}`;
    await this.record(job, "publish", failed);
    this.log.error(`${job.card.key}: ${job.rule.role} ${failed}`);
    return {
      closing: { outcome: "failed", ...report, summary: failed },
      comment: `${failed}. The work is on \`${job.branch}\`.`,
      label: '"Integration failed"',
      next: job.rule.failure,
    };
  }

  /** Reports a run that ended without an agent report: stopped by its abort signal, or failed. */
  private async reportFailure(job: RunningJob, closing: { outcome: "stopped" | "failed"; summary: string }): Promise<void> {
    const { card, rule } = job;
    if (closing.outcome === "stopped") {
      // The human (or a shutdown) decided where the card goes; leave its state alone.
      this.log.info(`${card.key}: ${closing.summary} (${rule.role})`);
      await this.record(job, "cancel", closing.summary);
      await this.commentOnRun(job, `${closing.summary}.`, '"Agent stopped"');
      return;
    }
    this.log.error(`${card.key}: ${closing.summary} (${rule.role})`);
    await this.record(job, "outcome", closing.summary);
    await this.commentOnRun(job, closing.summary, '"Agent failed"');
    await this.moveRun(job, rule.failure);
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

/** The agent's report on its card: where the work went (a pull request, or the integration branch it landed on). */
export function formatOutcome(
  outcome: AgentOutcome,
  { pullRequestUrl, integratedInto }: { pullRequestUrl?: string | null; integratedInto?: string } = {},
): string {
  const commits = outcome.commits.length > 0 ? outcome.commits.map((sha) => `\`${sha.slice(0, 9)}\``).join(", ") : "none";
  const lines = [`**Status:** ${outcome.status}`, `**Branch:** \`${outcome.branch}\``];
  if (integratedInto) lines.push(`**Integrated into:** \`${integratedInto}\``);
  lines.push(`**Commits:** ${commits}`);
  if (pullRequestUrl) lines.push(`**Pull request:** ${pullRequestUrl}`);
  lines.push("", outcome.summary);
  return lines.join("\n");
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

/** An agent report's branch, commits and summary: the closing of a run that reports instead of crashing. */
function reportOf(outcome: AgentOutcome): Omit<RunClosing, "outcome"> {
  return { branch: outcome.branch, commits: outcome.commits, summary: outcome.summary };
}

/** How a run that produced no agent report ends: stopped by an abort, or failed by a crash, named by who failed. */
function endedWithoutReport(signal: AbortSignal, error: unknown, who: string): { outcome: "stopped" | "failed"; summary: string } {
  return signal.aborted
    ? ({ outcome: "stopped", summary: `Agent stopped: ${describe(signal.reason)}` } as const)
    : ({ outcome: "failed", summary: `${who} failed: ${describe(error)}` } as const);
}

function verdictOn(card: Card, verdict: CardVerdict["verdict"], details: Pick<CardVerdict, "reason" | "runId">): CardVerdict {
  // A detail left undefined is left out of the status, which is written as JSON.
  return { repository: card.repository, cardKey: card.key, title: card.title, verdict, ...details };
}

/** How a stop comment names a spec: by its key, so that a sub-card's comment says which move stopped it. */
function specLabel(spec: Pick<Card, "key">): string {
  return `spec \`${spec.key}\``;
}

function branchFor(cardKey: CardKey): string {
  return `agent/${cardKey.toLowerCase()}`;
}

/** A sub-card is under autopilot when its spec is delegated and chains its sub-cards (ADR 0009). */
function underAutopilot(spec: Parent): boolean {
  return spec.delegated && spec.autopilot;
}

/** A spec's integration branch is the spec's own agent branch: `agent/<spec-key>` (ADR 0009). */
function integrationBranchOf(spec: Pick<Card, "key">): string {
  return branchFor(spec.key);
}

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/** A verdict's reason is one line on a panel: an error's first line says what went wrong. */
function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}
