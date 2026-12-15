import type { BoardId, CardKey, Repository } from "@baton/dispatcher-records";
import type { Board, Card, CardId, CardListing, CardQuery, IgnoredCard } from "../board.ts";
import { gitRunner, originRemote } from "../git.ts";
import { cardNeeds, labelNames, needLabelsFromEnv, type NeedLabels, parentNeeds } from "./labels.ts";
import type { BoardModule } from "./module.ts";

const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";
const PAGE_SIZE = 100;

const WORKFLOW_STATES = `
  query WorkflowStates($teamKey: String!) {
    workflowStates(filter: { team: { key: { eq: $teamKey } } }, first: 250) {
      nodes { id name position }
    }
  }`;

const LIST_ISSUES = `
  query ListIssues($filter: IssueFilter!, $first: Int!, $after: String) {
    issues(filter: $filter, first: $first, after: $after) {
      nodes {
        id identifier title description url state { name } labels { nodes { name } }
        # A card's blockers are the blocks relations pointing at it: each gives its source issue with its state.
        inverseRelations(first: 50) { nodes { type issue { id identifier state { name } } } }
        # The spec a card belongs to, and whether it is one: parent and children give the structure.
        parent { id identifier state { name } labels { nodes { name } } }
        children(first: 50) { nodes { id } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

const READ_SUB_CARDS = `
  query ReadSubCards($id: String!, $first: Int!, $after: String) {
    issue(id: $id) {
      children(first: $first, after: $after) {
        nodes {
          id identifier title description url state { name } labels { nodes { name } }
          inverseRelations(first: 50) { nodes { type issue { id identifier state { name } } } }
          parent { id identifier state { name } labels { nodes { name } } }
          children(first: 50) { nodes { id } }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }`;

const MOVE_ISSUE = `
  mutation MoveIssue($id: String!, $stateId: String!) {
    issueUpdate(id: $id, input: { stateId: $stateId }) { success }
  }`;

const CREATE_COMMENT = `
  mutation CreateComment($issueId: String!, $body: String!) {
    commentCreate(input: { issueId: $issueId, body: $body }) { success }
  }`;

type IssueNode = {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  state: { name: string };
  labels: { nodes: { name: string }[] };
  inverseRelations: { nodes: { type: string; issue: { id: string; identifier: string; state: { name: string } } }[] };
  parent: { id: string; identifier: string; state: { name: string }; labels: { nodes: { name: string }[] } } | null;
  children: { nodes: { id: string }[] };
};

export type LinearBoardOptions = {
  /** A personal API key: every write appears as its owner, so comments carry the agent role in their body. */
  apiKey: string;
  teamKey: string;
  /** The `owner/repo` every card of the team lands in: Linear issues carry no repository of their own. */
  repository: Repository;
  /** The labels the team's issues express their needs with. */
  labels: NeedLabels;
  fetch?: typeof fetch;
};

/** One Linear team seen as a board. Talks to the GraphQL API directly to keep each poll to a single request. */
export class LinearBoard implements Board {
  private readonly apiKey: string;
  private readonly teamKey: string;
  private readonly repository: Repository;
  private readonly labels: NeedLabels;
  private readonly fetch: typeof fetch;
  private stateIds?: Promise<Map<string, string>>;

  constructor(options: LinearBoardOptions) {
    this.apiKey = options.apiKey;
    this.teamKey = options.teamKey;
    this.repository = options.repository;
    this.labels = options.labels;
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  async states(): Promise<string[]> {
    return [...(await this.stateIdsByName()).keys()];
  }

  /**
   * Delegation is the only condition of the dispatch predicate Linear has (no ownership markers, one repository).
   * Claim states are read filtered on the delegation label; trigger states are read whole, so the cards that are not
   * delegated come back as ignored instead of being filtered out by the API. A running card those queries miss is
   * looked up by id, so the dispatcher can say where it went.
   */
  async listCards({ triggerStates, claimStates, running = [] }: CardQuery): Promise<CardListing> {
    const { cards, ignored } = await this.watchedCards(triggerStates, claimStates);
    const listed = new Set([...cards, ...ignored].map((card) => card.id));
    const missing = running.filter((id) => !listed.has(id));
    const departed = missing.length > 0 ? await this.issues({ id: { in: missing } }) : [];
    return { cards, ignored, departed };
  }

  private async watchedCards(triggerStates: string[], claimStates: string[]): Promise<Omit<CardListing, "departed">> {
    const { delegated } = this.labels;
    if (delegated === undefined) return { cards: await this.issuesIn([...triggerStates, ...claimStates]), ignored: [] };
    const claimed = claimStates.length > 0 ? await this.issuesIn(claimStates, delegated) : [];
    const triggered = triggerStates.length > 0 ? await this.issuesIn(triggerStates) : [];
    const ignored: IgnoredCard[] = triggered.filter((card) => !card.delegated).map((card) => ({ ...card, reason: "not delegated" }));
    return { cards: [...claimed, ...triggered.filter((card) => card.delegated)], ignored };
  }

  /** The team's cards in `states`, carrying `label` when it is given. */
  private issuesIn(states: string[], label?: string): Promise<Card[]> {
    const filter: Record<string, unknown> = { state: { name: { in: states } } };
    if (label !== undefined) filter.labels = { some: { name: { eq: label } } };
    return this.issues(filter);
  }

  /** The team's cards matching `filter`, following every page. */
  private async issues(filter: Record<string, unknown>): Promise<Card[]> {
    const teamFilter = { team: { key: { eq: this.teamKey } }, ...filter };
    const cards: Card[] = [];
    let after: string | null = null;
    do {
      const data: { issues: { nodes: IssueNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } =
        await this.request(LIST_ISSUES, { filter: teamFilter, first: PAGE_SIZE, after });
      cards.push(...data.issues.nodes.map((issue) => toCard(issue, this.repository, this.labels)));
      after = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
    } while (after !== null);
    return cards;
  }

  async moveCard(cardId: CardId, state: string): Promise<void> {
    const stateId = (await this.stateIdsByName()).get(state);
    if (!stateId) throw new Error(`Linear team ${this.teamKey} has no state "${state}"`);
    const data = await this.request<{ issueUpdate: { success: boolean } }>(MOVE_ISSUE, { id: cardId, stateId });
    if (!data.issueUpdate.success) throw new Error(`Linear refused to move ${cardId} to "${state}"`);
  }

  async comment(cardId: CardId, markdown: string, author: string): Promise<void> {
    const body = `**[agent:${author}]**\n\n${markdown}`;
    const data = await this.request<{ commentCreate: { success: boolean } }>(CREATE_COMMENT, { issueId: cardId, body });
    if (!data.commentCreate.success) throw new Error(`Linear refused the comment on ${cardId}`);
  }

  /** Linear has no field per role: the Attribution is a comment naming the role's driver. */
  async attribute(cardId: CardId, role: string, driver: string): Promise<void> {
    await this.comment(cardId, `**Attribution (${role}):** \`${driver}\``, role);
  }

  /** A spec's sub-cards, in every state, delegated or not: its children, following every page. */
  async subCards(cardId: CardId): Promise<Card[]> {
    const nodes: IssueNode[] = [];
    let after: string | null = null;
    do {
      const data: { issue: { children: { nodes: IssueNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } } =
        await this.request(READ_SUB_CARDS, { id: cardId, first: PAGE_SIZE, after });
      nodes.push(...data.issue.children.nodes);
      after = data.issue.children.pageInfo.hasNextPage ? data.issue.children.pageInfo.endCursor : null;
    } while (after !== null);
    return nodes.map((issue) => toCard(issue, this.repository, this.labels));
  }

  private stateIdsByName(): Promise<Map<string, string>> {
    this.stateIds ??= this.request<{ workflowStates: { nodes: { id: string; name: string; position?: number }[] } }>(WORKFLOW_STATES, {
      teamKey: this.teamKey,
    })
      .then((data) => new Map([...data.workflowStates.nodes].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((state) => [state.name, state.id])))
      .catch((error: unknown) => {
        this.stateIds = undefined;
        throw error;
      });
    return this.stateIds;
  }

  private async request<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetch(LINEAR_GRAPHQL_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: this.apiKey },
      body: JSON.stringify({ query, variables }),
    });
    const payload = (await response.json().catch(() => ({}))) as { data?: T; errors?: { message: string }[] };
    if (!response.ok || payload.errors?.length || payload.data === undefined) {
      const messages = payload.errors?.map((error) => error.message).join("; ") ?? "no data returned";
      throw new Error(`Linear API error (HTTP ${response.status}): ${messages}`);
    }
    return payload.data;
  }
}

/** Maps one issue onto a card: what its labels, and its parent's, say they need. */
function toCard(issue: IssueNode, repository: Repository, labels: NeedLabels): Card {
  return {
    id: issue.id as CardId,
    key: issue.identifier as CardKey,
    title: issue.title,
    description: issue.description ?? "",
    state: issue.state.name,
    ...cardNeeds(labelNames(issue.labels), labels),
    url: issue.url,
    repository,
    // The cards that must be Done before this one can start: blocks relations whose target is this issue.
    blockedBy: issue.inverseRelations.nodes
      .filter((relation) => relation.type === "blocks")
      .map((relation) => ({ key: relation.issue.identifier as CardKey, state: relation.issue.state.name })),
    // The spec a card belongs to, when it is a sub-card, with its key, current state and needs.
    parent: issue.parent
      ? {
          id: issue.parent.id as CardId,
          key: issue.parent.identifier as CardKey,
          state: issue.parent.state.name,
          ...parentNeeds(labelNames(issue.parent.labels), labels),
        }
      : undefined,
    // A card that has children is a spec, whatever its needs.
    hasSubCards: issue.children.nodes.length > 0,
  };
}

/**
 * A Linear team: its issues name no repository, so their work lands in the one the host checkout was cloned from.
 * State names follow the team's (MEN) casing.
 */
export const linear: BoardModule = {
  name: "linear",
  requiredEnv: ["LINEAR_API_KEY"],
  fromEnv(env) {
    const apiKey = env.LINEAR_API_KEY as string;
    const teamKey = env.LINEAR_TEAM_KEY ?? "MEN";
    const labels = needLabelsFromEnv(env, "agent");
    return {
      id: `linear:${teamKey}` as BoardId,
      description: `Linear team ${teamKey}`,
      defaults: { claim: "In Progress", success: "In Review", done: "Done", waiting: "Ready" },
      labels,
      // Linear links a pull request to the issue whose identifier follows a magic word such as "Part of".
      cardReference: (card) => card.key,
      async open(repoPath) {
        const origin = await originRemote(gitRunner(repoPath));
        const repository = `${origin.owner}/${origin.repo}` as Repository;
        return { board: new LinearBoard({ apiKey, teamKey, repository, labels }), repository };
      },
    };
  },
};
