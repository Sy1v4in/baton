import type { Card, Parent } from "../board.ts";

/**
 * The labels a board expresses a card's needs with. They belong to the board's configuration: the adapters are the
 * only code that reads labels, and the dispatcher only ever sees the needs.
 */
export type NeedLabels = {
  /** The label that hands a card to agents (`AGENT_LABEL`): a card without it is not delegated. Unset, every card is. */
  delegated?: string;
  /** The label that lets a spec chain its sub-cards (`AUTOPILOT_LABEL`). */
  autopilot: string;
  /** The label that runs a card in the cloud sandbox instead of the local one (`CLOUD_LABEL`). */
  cloud: string;
};

/** The board's labels from the environment, the delegation label defaulting to the board's own. */
export function needLabelsFromEnv(env: NodeJS.ProcessEnv, defaultDelegated: string): NeedLabels {
  return {
    delegated: env.AGENT_LABEL ?? defaultDelegated,
    autopilot: env.AUTOPILOT_LABEL ?? "autopilot",
    cloud: env.CLOUD_LABEL ?? "agent:cloud",
  };
}

/** What a card carrying `labels` needs. */
export function cardNeeds(labels: string[], config: NeedLabels): Pick<Card, "delegated" | "autopilot" | "target"> {
  return { ...parentNeeds(labels, config), target: labels.includes(config.cloud) ? "cloud" : "local" };
}

/** What a parent spec carrying `labels` needs: whether it is delegated and chains its sub-cards. */
export function parentNeeds(labels: string[], config: NeedLabels): Pick<Parent, "delegated" | "autopilot"> {
  return { delegated: config.delegated === undefined || labels.includes(config.delegated), autopilot: labels.includes(config.autopilot) };
}

/** The names of a GraphQL label connection, the shape both GitHub and Linear return. */
export function labelNames(labels: { nodes: { name: string }[] }): string[] {
  return labels.nodes.map((label) => label.name);
}
