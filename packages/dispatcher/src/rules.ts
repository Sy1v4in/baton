import type { HarnessName } from "./harnesses/harness.ts";

export type SandboxTarget = "local" | "cloud";

/** When a card sits in `trigger`, run the `role` agent and move the card through the other states. */
export type Rule = {
  role: string;
  trigger: string;
  /** State the card holds while the agent works. Moving the card out of it cancels the run. */
  claim: string;
  success: string;
  failure: string;
  /** The role's prompt, the same for every card whatever its labels. */
  promptFile: string;
  model: string;
  /** The harness the rule runs on, resolved from AGENT_HARNESS at load time. */
  harness: HarnessName;
};

export type DispatcherConfig = {
  rules: Rule[];
  /** Only cards with this label are handled, so agents never pick up a team's regular work. */
  label?: string;
  /** Cards with this label run in the cloud sandbox instead of the local one. */
  cloudLabel: string;
  /** The label that lets a spec be claimed from `Ready` and lets the dispatcher chain it (`AUTOPILOT_LABEL`). */
  autopilotLabel: string;
  maxConcurrent: number;
  /** The name of the board's done state: every state a blocker must reach before a card can start. */
  doneState: string;
  /** The name of the board's backlog state: the only state autopilot promotes a spec's sub-cards from. */
  backlogState: string;
};

/**
 * Rejects configurations that would be ambiguous or loop forever, listing every problem at once.
 * Chaining is allowed: one rule's `success` may be another rule's `trigger`.
 */
export function validateConfig(config: DispatcherConfig, boardStates: string[]): void {
  const problems: string[] = [];
  const known = new Set(boardStates);
  const triggers = config.rules.map((rule) => rule.trigger);
  const claims = config.rules.map((rule) => rule.claim);

  if (config.rules.length === 0) problems.push("no rules configured");
  if (!Number.isInteger(config.maxConcurrent) || config.maxConcurrent < 1) {
    problems.push(`maxConcurrent must be a positive integer, got ${config.maxConcurrent}`);
  }
  if (!known.has(config.doneState)) problems.push(`the board has no done state "${config.doneState}"`);
  if (!known.has(config.backlogState)) problems.push(`the board has no backlog state "${config.backlogState}"`);

  for (const rule of config.rules) {
    for (const state of [rule.trigger, rule.claim, rule.success, rule.failure]) {
      if (!known.has(state)) problems.push(`${rule.role}: unknown state "${state}"`);
    }
    if (triggers.includes(rule.claim)) {
      problems.push(`${rule.role}: claim state "${rule.claim}" is a trigger, claimed cards would be dispatched again`);
    }
    if (triggers.includes(rule.failure)) {
      problems.push(`${rule.role}: failure state "${rule.failure}" is a trigger, failures would retry forever`);
    }
    if (rule.success === rule.trigger) {
      problems.push(`${rule.role}: success state equals its own trigger, the agent would run forever`);
    }
  }

  for (const state of duplicates(triggers)) problems.push(`trigger state "${state}" is used by several rules`);
  for (const state of duplicates(claims)) problems.push(`claim state "${state}" is used by several rules`);

  if (problems.length > 0) {
    throw new Error(`Invalid dispatcher configuration:\n- ${problems.join("\n- ")}`);
  }
}

function duplicates(values: string[]): Set<string> {
  return new Set(values.filter((value, index) => values.indexOf(value) !== index));
}
