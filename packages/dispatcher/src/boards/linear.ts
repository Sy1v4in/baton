import type { Board, Card, CardQuery } from "../board.ts";

const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";
const PAGE_SIZE = 100;

const WORKFLOW_STATES = `
  query WorkflowStates($teamKey: String!) {
    workflowStates(filter: { team: { key: { eq: $teamKey } } }, first: 250) {
      nodes { id name }
    }
  }`;

const LIST_ISSUES = `
  query ListIssues($filter: IssueFilter!, $first: Int!, $after: String) {
    issues(filter: $filter, first: $first, after: $after) {
      nodes { id identifier title description url state { name } labels { nodes { name } } }
      pageInfo { hasNextPage endCursor }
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
};

export type LinearBoardOptions = {
  /** A personal API key: every write appears as its owner, so comments carry the agent role in their body. */
  apiKey: string;
  teamKey: string;
  /** The `owner/repo` every card of the team lands in: Linear issues carry no repository of their own. */
  repository: string;
  fetch?: typeof fetch;
};

/** One Linear team seen as a board. Talks to the GraphQL API directly to keep each poll to a single request. */
export class LinearBoard implements Board {
  private readonly apiKey: string;
  private readonly teamKey: string;
  private readonly repository: string;
  private readonly fetch: typeof fetch;
  private stateIds?: Promise<Map<string, string>>;

  constructor(options: LinearBoardOptions) {
    this.apiKey = options.apiKey;
    this.teamKey = options.teamKey;
    this.repository = options.repository;
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  async states(): Promise<string[]> {
    return [...(await this.stateIdsByName()).keys()];
  }

  async listCards(query: CardQuery): Promise<Card[]> {
    const filter: Record<string, unknown> = {
      team: { key: { eq: this.teamKey } },
      state: { name: { in: query.states } },
    };
    if (query.label !== undefined) filter.labels = { some: { name: { eq: query.label } } };

    const cards: Card[] = [];
    let after: string | null = null;
    do {
      const data: { issues: { nodes: IssueNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } =
        await this.request(LIST_ISSUES, { filter, first: PAGE_SIZE, after });
      cards.push(...data.issues.nodes.map((issue) => toCard(issue, this.repository)));
      after = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
    } while (after !== null);
    return cards;
  }

  async moveCard(cardId: string, state: string): Promise<void> {
    const stateId = (await this.stateIdsByName()).get(state);
    if (!stateId) throw new Error(`Linear team ${this.teamKey} has no state "${state}"`);
    const data = await this.request<{ issueUpdate: { success: boolean } }>(MOVE_ISSUE, { id: cardId, stateId });
    if (!data.issueUpdate.success) throw new Error(`Linear refused to move ${cardId} to "${state}"`);
  }

  async comment(cardId: string, markdown: string, author: string): Promise<void> {
    const body = `**[agent:${author}]**\n\n${markdown}`;
    const data = await this.request<{ commentCreate: { success: boolean } }>(CREATE_COMMENT, { issueId: cardId, body });
    if (!data.commentCreate.success) throw new Error(`Linear refused the comment on ${cardId}`);
  }

  /** Linear has no ownership field; the claim surfaces the agent's runtime as a comment, mirroring GitHub's Driver. */
  async claim(cardId: string, driver: string): Promise<void> {
    const body = `**[agent:${driver}]**\n\nAgent claimed this card and is working on it.`;
    const data = await this.request<{ commentCreate: { success: boolean } }>(CREATE_COMMENT, { issueId: cardId, body });
    if (!data.commentCreate.success) throw new Error(`Linear refused the claim comment on ${cardId}`);
  }

  private stateIdsByName(): Promise<Map<string, string>> {
    this.stateIds ??= this.request<{ workflowStates: { nodes: { id: string; name: string }[] } }>(WORKFLOW_STATES, {
      teamKey: this.teamKey,
    })
      .then((data) => new Map(data.workflowStates.nodes.map((state) => [state.name, state.id])))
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

function toCard(issue: IssueNode, repository: string): Card {
  return {
    id: issue.id,
    key: issue.identifier,
    title: issue.title,
    description: issue.description ?? "",
    state: issue.state.name,
    labels: issue.labels.nodes.map((label) => label.name),
    url: issue.url,
    repository,
  };
}
