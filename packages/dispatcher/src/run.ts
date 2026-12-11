import type { RunClosing } from "@baton/dispatcher-records";
import type { AgentOutcome, Closing, Landing } from "./dispatcher.ts";
import type { Rule } from "./rules.ts";
import type { Decider } from "./tick.ts";

/** How many closing integrator attempts run before a spec is blocked, when the integration branch keeps moving. */
const CLOSING_ATTEMPTS = 3;

/** How many integrator runs resolve one integration before its card is blocked (ADR 0009). */
const MAX_INTEGRATOR_RUNS = 3;

/**
 * Where a started run's work goes once its agent is done: a card's pull request (a standalone card, or a sub-card
 * without autopilot), a sub-card's spec integration branch (under autopilot), or a finished spec's closing chain.
 */
export type RunFlow = "card" | "sub-card" | "closing";

/** The agent that runs now, in one slot and on one card: a run's chain of agents, from its claim to its outcome. */
export type RunStage = "agent" | "integrator" | "closing reviewer" | "closing integrator";

export type RunState = {
  stage: RunStage;
  /** Integrator runs started on the integration of the run's work. */
  integrators: number;
  /** Closing integrator runs started: a rejected lease starts another, within a bound. */
  attempts: number;
};

/** The ending of a run on its card, decided before the board is touched: its closing, its last comment and where it goes. */
export type RunEnding = {
  closing: RunClosing;
  comment: string;
  label: string;
  /** Absent when the card stays where it is: a human moved it (a stopped run), or closing goes on. */
  next?: string;
};

export type RunCommand =
  | { type: "Begin" }
  | { type: "ReportAgentRun"; result: { status: "reported"; outcome: AgentOutcome } | { status: "ended"; aborted: boolean; cause: unknown } }
  | { type: "ReportLanding"; outcome: AgentOutcome; result: Landing | { status: "failed"; error: unknown } }
  | { type: "ReportClosePush"; outcome: AgentOutcome; result: Closing | { status: "failed"; error: unknown } }
  | { type: "ReportPublish"; outcome: AgentOutcome; result: { status: "published"; url: string | null } | { status: "failed"; error: unknown } };

/** A run's events; the timeline records most of them, by the kind each names. */
export type RunEvent =
  | { type: "AgentRunRequested"; stage: RunStage }
  /** Timeline `outcome`. */
  | { type: "AgentReported"; who: string; outcome: AgentOutcome }
  /** Timeline `cancel`: the human (or a shutdown) decided where the card goes. */
  | { type: "AgentStopped"; summary: string }
  /** Timeline `outcome`. */
  | { type: "AgentFailed"; summary: string }
  | { type: "LandingRequested"; outcome: AgentOutcome }
  /** Timeline `publish`. */
  | { type: "Landed"; commits: string[] }
  /** Timeline `publish`. */
  | { type: "IntegrationFailed"; summary: string }
  /** The run so far is closed as `handedOver`, and an integrator's run continues it, in the same slot, the card unmoved. */
  | { type: "IntegratorStarted"; handedOver: RunClosing }
  | { type: "ClosingIntegratorStarted" }
  | { type: "ClosePushRequested"; outcome: AgentOutcome }
  | { type: "LeaseRejected"; attempt: number; of: number }
  /** Timeline `publish`. */
  | { type: "ClosePushFailed"; summary: string }
  | { type: "PublishRequested"; outcome: AgentOutcome }
  /** Timeline `publish`. */
  | { type: "Published"; url: string }
  /** Timeline `publish`. */
  | { type: "PublishFailed"; summary: string }
  | { type: "RunEnded"; ending: RunEnding };

export type RunRules = {
  flow: RunFlow;
  /** The rule the run was started for: a card's, or the spec's for its closing. */
  rule: Rule;
  doneState: string;
  /** The branch the run works on. */
  branch: string;
  /** The integration branch a sub-card under autopilot lands on, or the closing spec's own. */
  integrationBranch?: string;
};

/**
 * The life of a started run, from its first agent to its ending on the card. A card's agent is followed by its pull
 * request; a sub-card's under autopilot by its landing on the integration branch, with integrator runs on conflict;
 * a closing reviewer by the landing of its fixes, then the closing integrator, the lease push and the spec's pull
 * request.
 */
export function runDecider({ flow, rule, doneState, branch, integrationBranch = branch }: RunRules): Decider<RunState, RunCommand, RunEvent> {
  function decide(command: RunCommand, state: RunState): RunEvent[] {
    switch (command.type) {
      case "Begin":
        return [runAgent(flow === "closing" ? "closing reviewer" : "agent")];
      case "ReportAgentRun":
        return command.result.status === "reported" ? reported(command.result.outcome, state) : ended(command.result, state);
      case "ReportLanding":
        return landing(command.outcome, command.result, state);
      case "ReportClosePush":
        return closePush(command.outcome, command.result, state);
      case "ReportPublish":
        return publish(command.outcome, command.result);
    }
  }

  function reported(outcome: AgentOutcome, state: RunState): RunEvent[] {
    const report: RunEvent = { type: "AgentReported", who: whoRuns(state.stage), outcome };
    if (outcome.status === "blocked") return [report, { type: "RunEnded", ending: blocked(outcome, state.stage) }];
    switch (state.stage) {
      // A sub-card under autopilot is integrated, not published: its spec gets the only pull request. Any other card,
      // a sub-card without autopilot included, is published.
      case "agent":
        return [report, flow === "sub-card" ? { type: "LandingRequested", outcome } : { type: "PublishRequested", outcome }];
      // An integrator's work is landed again; the closing reviewer's fixes are landed as a sub-card's are.
      case "integrator":
      case "closing reviewer":
        return [report, { type: "LandingRequested", outcome }];
      // The integrator touches the branch last: the host closes it with a lease push, then opens the pull request.
      case "closing integrator":
        return [report, { type: "ClosePushRequested", outcome }];
    }
  }

  function blocked(outcome: AgentOutcome, stage: RunStage): RunEnding {
    switch (stage) {
      case "integrator": {
        const summary = `Integration blocked: ${outcome.summary}`;
        return { closing: { outcome: "blocked", ...reportOf(outcome), summary }, comment: summary, label: '"Integration blocked"', next: rule.failure };
      }
      case "closing integrator":
        return reportEnding({ outcome: "blocked", branch, commits: outcome.commits, summary: outcome.summary }, outcome, rule.failure);
      default:
        return reportEnding({ outcome: "blocked", ...reportOf(outcome) }, outcome, rule.failure);
    }
  }

  /** A run that produced no agent report: stopped by an abort, which leaves the card where it went, or failed. */
  function ended({ aborted, cause }: { aborted: boolean; cause: unknown }, state: RunState): RunEvent[] {
    const ending: RunEnding = aborted
      ? stoppedEnding(`Agent stopped: ${describe(cause)}`)
      : failedEnding(`${whoRuns(state.stage)} failed: ${describe(cause)}`, '"Agent failed"');
    const summary = ending.closing.summary ?? "";
    // An integrator's stop or crash reaches the timeline only through its comment.
    if (state.stage === "integrator") return [{ type: "RunEnded", ending }];
    return [aborted ? { type: "AgentStopped", summary } : { type: "AgentFailed", summary }, { type: "RunEnded", ending }];
  }

  /**
   * A landed branch ends a sub-card's run in the done state, which unblocks the sub-cards it blocks, and lets closing
   * go on to its integrator. A conflict hands the branch to an integrator run, until it lands or the bound is reached.
   */
  function landing(outcome: AgentOutcome, result: Extract<RunCommand, { type: "ReportLanding" }>["result"], state: RunState): RunEvent[] {
    const report = reportOf(outcome);
    if (result.status === "failed") return integrationFailed(report, describe(result.error));
    if (result.status === "landed") {
      const { commits } = result;
      const ending: RunEnding = {
        closing: { outcome: "done", ...report, commits },
        comment: formatOutcome({ ...outcome, commits }, { integratedInto: integrationBranch }),
        label: "the agent's report",
      };
      if (flow !== "closing") return [{ type: "Landed", commits }, { type: "RunEnded", ending: { ...ending, next: doneState } }];
      return [{ type: "Landed", commits }, { type: "RunEnded", ending }, { type: "ClosingIntegratorStarted" }, runAgent("closing integrator")];
    }
    if (state.integrators >= MAX_INTEGRATOR_RUNS) {
      const files = result.files.map((file) => `\`${file}\``).join(", ");
      return integrationFailed(
        report,
        `rebasing \`${outcome.branch}\` onto \`${integrationBranch}\` still conflicts in ${files} after ${MAX_INTEGRATOR_RUNS} integrator run(s)`,
      );
    }
    return [{ type: "IntegratorStarted", handedOver: { outcome: "done", ...report } }, runAgent("integrator")];
  }

  function integrationFailed(report: Omit<RunClosing, "outcome">, reason: string): RunEvent[] {
    const summary = `Integration failed: ${reason}`;
    const ending: RunEnding = {
      closing: { outcome: "failed", ...report, summary },
      comment: `${summary}. The work is on \`${branch}\`.`,
      label: '"Integration failed"',
      next: rule.failure,
    };
    return [{ type: "IntegrationFailed", summary }, { type: "RunEnded", ending }];
  }

  /** A rejected lease means someone pushed to the branch while the integrator ran: it restarts from the new tip. */
  function closePush(outcome: AgentOutcome, result: Extract<RunCommand, { type: "ReportClosePush" }>["result"], state: RunState): RunEvent[] {
    if (result.status === "failed") {
      const summary = `Closing push failed: ${describe(result.error)}`;
      return [{ type: "ClosePushFailed", summary }, { type: "RunEnded", ending: failedEnding(summary, '"Closing failed"', { branch }) }];
    }
    if (result.status === "pushed") return [{ type: "PublishRequested", outcome }];
    const rejected: RunEvent = { type: "LeaseRejected", attempt: state.attempts, of: CLOSING_ATTEMPTS };
    if (state.attempts < CLOSING_ATTEMPTS) return [rejected, runAgent("closing integrator")];
    const summary = `Closing failed: the integration branch ${integrationBranch} kept moving under ${CLOSING_ATTEMPTS} integrator runs`;
    return [rejected, { type: "RunEnded", ending: failedEnding(summary, '"Closing failed"', { branch }) }];
  }

  /** The agent's work exists on the branch whether or not publishing failed: a failed publish is never re-run. */
  function publish(outcome: AgentOutcome, result: Extract<RunCommand, { type: "ReportPublish" }>["result"]): RunEvent[] {
    const report = reportOf(outcome);
    if (result.status === "failed") {
      const summary = `Publishing failed: ${describe(result.error)}`;
      return [{ type: "PublishFailed", summary }, { type: "RunEnded", ending: failedEnding(summary, '"Publishing failed"', report) }];
    }
    const { url } = result;
    const ending: RunEnding = {
      closing: { outcome: "done", ...report, pullRequestUrl: url ?? undefined },
      comment: formatOutcome(outcome, { pullRequestUrl: url }),
      label: "the agent's report",
      next: rule.success,
    };
    return [...(url ? [{ type: "Published", url } as const] : []), { type: "RunEnded", ending }];
  }

  function failedEnding(summary: string, label: string, report: Omit<RunClosing, "outcome" | "summary"> = {}): RunEnding {
    return { closing: { outcome: "failed", ...report, summary }, comment: summary, label, next: rule.failure };
  }

  return { initialState, decide, evolve };
}

function initialState(): RunState {
  return { stage: "agent", integrators: 0, attempts: 0 };
}

function evolve(state: RunState, event: RunEvent): RunState {
  switch (event.type) {
    case "AgentRunRequested":
      return { ...state, stage: event.stage, attempts: event.stage === "closing integrator" ? state.attempts + 1 : state.attempts };
    case "IntegratorStarted":
      return { ...state, integrators: state.integrators + 1 };
    default:
      return state;
  }
}

function runAgent(stage: RunStage): RunEvent {
  return { type: "AgentRunRequested", stage };
}

/** Who a run's report or crash is named after, on its timeline and in its comments. */
function whoRuns(stage: RunStage): string {
  switch (stage) {
    case "agent":
      return "Agent";
    case "integrator":
      return "Integrator";
    case "closing reviewer":
      return "Closing reviewer";
    case "closing integrator":
      return "Closing integrator";
  }
}

/** The agent's report as the run's last comment. */
function reportEnding(closing: RunClosing, outcome: AgentOutcome, next: string): RunEnding {
  return { closing, comment: formatOutcome(outcome), label: "the agent's report", next };
}

/** The human (or a shutdown) decided where the card goes: its state is left alone. */
function stoppedEnding(summary: string): RunEnding {
  return { closing: { outcome: "stopped", summary }, comment: `${summary}.`, label: '"Agent stopped"' };
}

/** An agent report's branch, commits and summary: the closing of a run that reports instead of crashing. */
function reportOf(outcome: AgentOutcome): Omit<RunClosing, "outcome"> {
  return { branch: outcome.branch, commits: outcome.commits, summary: outcome.summary };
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

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
