import { describe, expect, it } from "vitest";
import type { AgentOutcome } from "../src/dispatcher.ts";
import type { Rule } from "../src/rules.ts";
import { type RunCommand, runDecider, type RunEnding, type RunEvent, type RunRules } from "../src/run.ts";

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

function outcome(status: AgentOutcome["status"], summary = "Did the work.", branch = "agent/men-1"): AgentOutcome {
  return { status, summary, branch, commits: ["0123456789abcdef"] };
}

const reported = (agentOutcome: AgentOutcome): RunCommand => ({ type: "ReportAgentRun", result: { status: "reported", outcome: agentOutcome } });
const crashed = (message: string): RunCommand => ({ type: "ReportAgentRun", result: { status: "ended", aborted: false, cause: new Error(message) } });
const conflicted = (agentOutcome: AgentOutcome): RunCommand => ({
  type: "ReportLanding",
  outcome: agentOutcome,
  result: { status: "conflict", files: ["src/orders.ts"] },
});
const landed = (agentOutcome: AgentOutcome): RunCommand => ({ type: "ReportLanding", outcome: agentOutcome, result: { status: "landed", commits: ["fedcba987654"] } });
const landingFailed = (agentOutcome: AgentOutcome, message: string): RunCommand => ({
  type: "ReportLanding",
  outcome: agentOutcome,
  result: { status: "failed", error: new Error(message) },
});

/** Plays the commands through a run's decider from its start, as the dispatcher does, and returns every event decided. */
function play(commands: RunCommand[], rules: Partial<RunRules> = {}): RunEvent[] {
  const { initialState, decide, evolve } = runDecider({ flow: "card", rule: builder, doneState: "Done", branch: "agent/men-1", ...rules });
  let state = initialState();
  return [{ type: "Begin" } as const, ...commands].flatMap((command) => {
    const events = decide(command, state);
    state = events.reduce(evolve, state);
    return events;
  });
}

/** How the run ended on its card: its last `RunEnded`. */
function endingOf(events: RunEvent[]): RunEnding | undefined {
  return events.findLast((event) => event.type === "RunEnded")?.ending;
}

function types(events: RunEvent[]): RunEvent["type"][] {
  return events.map((event) => event.type);
}

describe("A card's run", () => {
  it("moves a card whose publishing failed to the failure state, saying so, without running another agent", () => {
    const done = outcome("done");
    const events = play([reported(done), { type: "ReportPublish", outcome: done, result: { status: "failed", error: new Error("rate limited") } }]);

    expect(types(events)).toEqual(["AgentRunRequested", "AgentReported", "PublishRequested", "PublishFailed", "RunEnded"]);
    expect(endingOf(events)).toMatchObject({ comment: "Publishing failed: rate limited", next: "Blocked", closing: { outcome: "failed" } });
  });
});

describe("A sub-card's run under autopilot", () => {
  const subCard: Partial<RunRules> = { flow: "sub-card", integrationBranch: "agent/men-9" };

  it("lands nothing for a sub-card its builder reports blocked", () => {
    const events = play([reported(outcome("blocked", "Missing the menu API."))], subCard);

    expect(types(events)).not.toContain("LandingRequested");
    expect(endingOf(events)).toMatchObject({ next: "Blocked", closing: { outcome: "blocked", summary: "Missing the menu API." } });
  });

  it("moves a sub-card whose landing fails to the failure state, naming where its work is", () => {
    const done = outcome("done");
    const events = play([reported(done), landingFailed(done, "fatal: unable to access the remote: Connection refused")], subCard);

    expect(endingOf(events)).toMatchObject({
      comment: "Integration failed: fatal: unable to access the remote: Connection refused. The work is on `agent/men-1`.",
      next: "Blocked",
    });
  });

  it("hands a conflict to integrator runs, and moves the sub-card to the failure state once three of them did not land it", () => {
    const done = outcome("done");
    const resolved = outcome("done", "Resolved.");
    const events = play(
      [reported(done), conflicted(done), ...Array.from({ length: 3 }, () => [reported(resolved), conflicted(resolved)]).flat()],
      subCard,
    );

    expect(events.filter((event) => event.type === "IntegratorStarted")).toHaveLength(3);
    expect(endingOf(events)).toMatchObject({
      comment: "Integration failed: rebasing `agent/men-1` onto `agent/men-9` still conflicts in `src/orders.ts` after 3 integrator run(s). The work is on `agent/men-1`.",
      next: "Blocked",
    });
  });

  it("moves a sub-card to the failure state when its integrator reports blocked", () => {
    const done = outcome("done");
    const events = play([reported(done), conflicted(done), reported(outcome("blocked", "Which side of the conflict is canonical?"))], subCard);

    expect(endingOf(events)).toMatchObject({
      comment: "Integration blocked: Which side of the conflict is canonical?",
      label: '"Integration blocked"',
      next: "Blocked",
    });
  });

  it("moves a sub-card to the failure state when its integrator crashes", () => {
    const done = outcome("done");
    const events = play([reported(done), conflicted(done), crashed("out of memory")], subCard);

    expect(events).toContainEqual({ type: "AgentFailed", summary: "Integrator failed: out of memory" });
    expect(endingOf(events)).toMatchObject({ comment: "Integrator failed: out of memory", next: "Blocked" });
  });
});

describe("A spec's closing", () => {
  const closing: Partial<RunRules> = { flow: "closing", branch: "agent/men-9" };
  const reviewed = outcome("done", "Reviewed.", "agent/men-9");
  const integrated = outcome("done", "Rebased and green.", "agent/men-9");
  /** The reviewer's commits landed: the closing integrator runs next. */
  const toTheIntegrator = [reported(reviewed), landed(reviewed)];

  it("moves the spec to the failure state when the reviewer crashes, without starting the integrator", () => {
    const events = play([crashed("sandbox exploded")], closing);

    expect(types(events)).not.toContain("ClosingIntegratorStarted");
    expect(endingOf(events)).toMatchObject({ comment: "Closing reviewer failed: sandbox exploded", next: "Blocked" });
  });

  it("moves the spec to the failure state when landing the reviewer's commits fails, without starting the integrator", () => {
    const events = play([reported(reviewed), landingFailed(reviewed, "fatal: unable to access the remote")], closing);

    expect(types(events)).not.toContain("ClosingIntegratorStarted");
    expect(endingOf(events)).toMatchObject({ comment: expect.stringContaining("Integration failed: fatal: unable to access the remote"), next: "Blocked" });
  });

  it("moves the spec to the failure state when the closing integrator crashes", () => {
    const events = play([...toTheIntegrator, crashed("sandbox exploded")], closing);

    expect(endingOf(events)).toMatchObject({ comment: "Closing integrator failed: sandbox exploded", next: "Blocked" });
  });

  it("moves the spec to the failure state when the closing push fails", () => {
    const events = play(
      [...toTheIntegrator, reported(integrated), { type: "ReportClosePush", outcome: integrated, result: { status: "failed", error: new Error("Connection refused") } }],
      closing,
    );

    expect(endingOf(events)).toMatchObject({
      comment: "Closing push failed: Connection refused",
      label: '"Closing failed"',
      next: "Blocked",
      closing: { outcome: "failed", branch: "agent/men-9" },
    });
  });

  it("restarts the closing integrator after a rejected lease, and blocks the spec once the branch kept moving under three", () => {
    const rejected: RunCommand = { type: "ReportClosePush", outcome: integrated, result: { status: "lease-rejected" } };
    const events = play([...toTheIntegrator, ...Array.from({ length: 3 }, () => [reported(integrated), rejected]).flat()], closing);

    expect(events.filter((event) => event.type === "AgentRunRequested" && event.stage === "closing integrator")).toHaveLength(3);
    expect(endingOf(events)).toMatchObject({
      comment: "Closing failed: the integration branch agent/men-9 kept moving under 3 integrator runs",
      next: "Blocked",
    });
  });

  it("moves the spec to the failure state when publishing its pull request fails", () => {
    const events = play(
      [
        ...toTheIntegrator,
        reported(integrated),
        { type: "ReportClosePush", outcome: integrated, result: { status: "pushed" } },
        { type: "ReportPublish", outcome: integrated, result: { status: "failed", error: new Error("graphql: rate limited") } },
      ],
      closing,
    );

    expect(endingOf(events)).toMatchObject({ comment: "Publishing failed: graphql: rate limited", next: "Blocked" });
  });
});
