import type { BoardId, CardKey, Repository } from "@baton/dispatcher-records";
import type { Board, Card, CardId, CardListing, CardQuery, IgnoredCard, IgnoredReason, Parent } from "../board.ts";
import { positiveInt } from "../env.ts";
import { graphqlRequest } from "../github/graphql.ts";
import { cardNeeds, labelNames, needLabelsFromEnv, type NeedLabels, parentNeeds } from "./labels.ts";
import type { BoardModule } from "./module.ts";

const PAGE_SIZE = 100;

const PROJECT_FIELDS = `
  query ProjectFields($login: String!, $number: Int!) {
    user(login: $login) {
      projectV2(number: $number) {
        id
        fields(first: 50) {
          nodes {
            ... on ProjectV2SingleSelectField { name id options { id name } }
            ... on ProjectV2FieldCommon { name id }
          }
        }
      }
    }
  }`;

const LIST_ITEMS = `
  query ListItems($login: String!, $number: Int!, $cursor: String) {
    user(login: $login) {
      projectV2(number: $number) {
        items(first: ${PAGE_SIZE}, after: $cursor) {
          nodes {
            id
            content {
              __typename
              ... on Issue {
                id number title body url
                labels(first: 30) { nodes { name } }
                assignees(first: 30) { nodes { login } }
                repository { nameWithOwner }
                blockedBy(first: 50) { nodes { id number } }
                parent { id number labels(first: 30) { nodes { name } } }
                subIssues(first: 50) { nodes { id number } }
              }
            }
            status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
            driver: fieldValueByName(name: "Driver") { ... on ProjectV2ItemFieldTextValue { text } }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`;

const SUB_CARDS = `
  query SubCards($id: ID!, $cursor: String) {
    node(id: $id) {
      ... on Issue {
        subIssues(first: ${PAGE_SIZE}, after: $cursor) {
          nodes {
            id number title body url
            labels(first: 30) { nodes { name } }
            assignees(first: 30) { nodes { login } }
            repository { nameWithOwner }
            blockedBy(first: 50) { nodes { id number } }
            parent { id number labels(first: 30) { nodes { name } } }
            subIssues(first: 50) { nodes { id number } }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`;

const VIEWER = `
  query Viewer {
    viewer { id login }
  }`;

const UPDATE_ITEM = `
  mutation UpdateItem($projectId: ID!, $itemId: ID!, $fieldId: ID!, $optionId: String!) {
    updateProjectV2ItemFieldValue(input: {
      projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: { singleSelectOptionId: $optionId }
    }) { projectV2Item { id } }
  }`;

const COMMENT_ON_ISSUE = `
  mutation CommentOnIssue($issueId: ID!, $body: String!) {
    addComment(input: { subjectId: $issueId, body: $body }) { subject { id } }
  }`;

// The Assignable interface exposes assignees but not id (Node's id), so select a concrete field
// to confirm the call; the returned value is unused anyway.
const ADD_ASSIGNEES = `
  mutation AddAssignees($issueId: ID!, $userIds: [ID!]!) {
    addAssigneesToAssignable(input: { assignableId: $issueId, assigneeIds: $userIds }) { assignable { assignees { totalCount } } }
  }`;

const REMOVE_ASSIGNEES = `
  mutation RemoveAssignees($issueId: ID!, $userIds: [ID!]!) {
    removeAssigneesFromAssignable(input: { assignableId: $issueId, assigneeIds: $userIds }) { assignable { assignees { totalCount } } }
  }`;

const CLEAR_DRIVER = `
  mutation ClearDriver($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
    clearProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId }) { projectV2Item { id } }
  }`;

const SET_DRIVER = `
  mutation SetDriver($projectId: ID!, $itemId: ID!, $fieldId: ID!, $text: String!) {
    updateProjectV2ItemFieldValue(input: {
      projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: { text: $text }
    }) { projectV2Item { id } }
  }`;

/** The project's text field holding the Attribution of each agent role's work. */
const ATTRIBUTION_FIELDS: Record<string, string> = {
  griller: "Grilled by",
  builder: "Built by",
  reviewer: "Reviewed by",
  integrator: "Integrated by",
};

type FieldNode = { name: string; id: string; options?: { id: string; name: string }[] };

type ProjectInfo = {
  projectId: string;
  statusFieldId: string;
  optionIdByName: Map<string, string>;
  driverFieldId: string | null;
  fieldIdByName: Map<string, string>;
};

type IssueContent = {
  __typename: string;
  id: string;
  number: number;
  title: string;
  body: string | null;
  url: string;
  labels: { nodes: { name: string }[] };
  assignees: { nodes: { login: string }[] };
  repository: { nameWithOwner: string };
  blockedBy: { nodes: { id: string; number: number }[] };
  parent: { id: string; number: number; labels: { nodes: { name: string }[] } } | null;
  subIssues: { nodes: { id: string; number: number }[] };
};

type ItemNode = {
  id: string;
  content: IssueContent | null;
  status: { name: string } | null;
  driver: { text: string } | null;
};

type SubCardsPayload = {
  node: { subIssues: { nodes: IssueContent[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };
};

type ItemsPayload = {
  user: { projectV2: { items: { nodes: ItemNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } };
};

export type GitHubBoardOptions = {
  token: string;
  /** Owner login and repository name the board's cards belong to. */
  owner: string;
  repo: string;
  /** The GitHub project (Projects v2) number under the owner. */
  projectNumber: number;
  /** Name of the project field holding the agent the card was handed to. */
  driverField?: string;
  /** The labels the board's issues express their needs with. */
  labels: NeedLabels;
  fetch?: typeof fetch;
};

/**
 * One GitHub Projects v2 board. A card is an issue of the repository; its state is the value of the
 * project's Status single-select field, never the issue's open/closed state.
 */
export class GitHubBoard implements Board {
  private readonly token: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly projectNumber: number;
  private readonly driverField: string;
  private readonly labels: NeedLabels;
  private readonly fetch: typeof fetch;
  private projectInfoPromise?: Promise<ProjectInfo>;
  private readonly itemIdByIssueId = new Map<CardId, string>();

  constructor(options: GitHubBoardOptions) {
    this.token = options.token;
    this.owner = options.owner;
    this.repo = options.repo;
    this.projectNumber = options.projectNumber;
    this.driverField = options.driverField ?? "Driver";
    this.labels = options.labels;
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  async states(): Promise<string[]> {
    return [...(await this.projectInfo()).optionIdByName.keys()];
  }

  async listCards(query: CardQuery): Promise<CardListing> {
    const wantedRepo = `${this.owner}/${this.repo}`;
    const running = new Set(query.running ?? []);
    // Every issue of the project, in any state: a blocker's own state is its Status field value here, so map them
    // before judging the cards. A blocker issue the project does not hold (outside this board) is left without a
    // state, which the dispatcher reads as an open blocker.
    const stateByIssueId = new Map<string, string>();
    const items: { item: ItemNode; issue: IssueContent; state: string }[] = [];
    let cursor: string | null = null;
    do {
      const data = await this.request<ItemsPayload>(LIST_ITEMS, {
        login: this.owner,
        number: this.projectNumber,
        cursor,
      });
      const page: ItemsPayload["user"]["projectV2"]["items"] = data.user.projectV2.items;
      for (const item of page.nodes) {
        const issue = item.content?.__typename === "Issue" ? item.content : null;
        if (!issue) continue;
        const state = item.status?.name ?? "";
        stateByIssueId.set(issue.id, state);
        this.itemIdByIssueId.set(issue.id as CardId, item.id);
        items.push({ item, issue, state });
      }
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);

    const cards: Card[] = [];
    const ignored: IgnoredCard[] = [];
    const departed: Card[] = [];
    for (const { item, issue, state } of items) {
      const trigger = query.triggerStates.includes(state);
      const watched = trigger || query.claimStates.includes(state);
      if (!watched && !running.has(issue.id as CardId)) continue;
      const card: Card = toCard(issue, state, stateByIssueId, this.labels);
      const reason = missedCondition(card, wantedRepo);
      // In a claim state, only the dispatcher's own cards matter: an owned card there is its agent at work.
      const missed = trigger ? (reason ?? ownership(issue, item)) : reason;
      if (trigger && missed) {
        ignored.push({ ...card, reason: missed });
        continue;
      }
      if (!watched || missed) {
        if (running.has(issue.id as CardId)) departed.push(card);
        continue;
      }
      cards.push(card);
    }
    return { cards, ignored, departed };
  }

  /** A spec's sub-cards, in every state, delegated or not: its sub-issues, staged by the project's Status. */
  async subCards(cardId: CardId): Promise<Card[]> {
    const nodes: IssueContent[] = [];
    let cursor: string | null = null;
    do {
      const data: SubCardsPayload = await this.request(SUB_CARDS, { id: cardId, cursor });
      const page = data.node.subIssues;
      nodes.push(...page.nodes);
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    const stateByIssueId = await this.itemStates();
    return nodes.map((issue) => toCard(issue, stateByIssueId.get(issue.id) ?? "", stateByIssueId, this.labels));
  }

  /** Every issue of the project with its Status, the book the reads state their cards and parents with; maps each to its item. */
  private async itemStates(): Promise<Map<string, string>> {
    const stateByIssueId = new Map<string, string>();
    let cursor: string | null = null;
    do {
      const data = await this.request<ItemsPayload>(LIST_ITEMS, {
        login: this.owner,
        number: this.projectNumber,
        cursor,
      });
      const page: ItemsPayload["user"]["projectV2"]["items"] = data.user.projectV2.items;
      for (const item of page.nodes) {
        const issue = item.content?.__typename === "Issue" ? item.content : null;
        if (!issue) continue;
        stateByIssueId.set(issue.id, item.status?.name ?? "");
        this.itemIdByIssueId.set(issue.id as CardId, item.id);
      }
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    return stateByIssueId;
  }

  async moveCard(cardId: CardId, state: string): Promise<void> {
    const info = await this.projectInfo();
    const optionId = info.optionIdByName.get(state);
    if (!optionId) throw new Error(`GitHub project ${this.projectNumber} has no state "${state}"`);
    await this.request<{ updateProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(UPDATE_ITEM, {
      projectId: info.projectId,
      itemId: await this.itemId(cardId),
      fieldId: info.statusFieldId,
      optionId,
    });
  }

  async comment(cardId: CardId, markdown: string, author: string): Promise<void> {
    const body = `**[agent:${author}]**\n\n${markdown}`;
    await this.request<{ addComment: { subject: { id: string } } }>(COMMENT_ON_ISSUE, { issueId: cardId, body });
  }

  async claim(cardId: CardId, driver: string): Promise<void> {
    const info = await this.projectInfo();
    if (!info.driverFieldId) throw new Error(`GitHub project ${this.projectNumber} has no "${this.driverField}" field`);
    const [viewerData, itemId] = await Promise.all([
      this.request<{ viewer: { id: string; login: string } }>(VIEWER, {}),
      this.itemId(cardId),
    ]);
    await this.request<{ addAssigneesToAssignable: { assignable: { assignees: { totalCount: number } } } }>(ADD_ASSIGNEES, {
      issueId: cardId,
      userIds: [viewerData.viewer.id],
    });
    await this.request<{ updateProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(SET_DRIVER, {
      projectId: info.projectId,
      itemId,
      fieldId: info.driverFieldId,
      text: driver,
    });
  }

  async attribute(cardId: CardId, role: string, driver: string): Promise<void> {
    const name = ATTRIBUTION_FIELDS[role];
    if (!name) throw new Error(`No attribution field for the ${role} role`);
    const info = await this.projectInfo();
    const fieldId = info.fieldIdByName.get(name);
    if (!fieldId) throw new Error(`GitHub project ${this.projectNumber} has no "${name}" field`);
    await this.request<{ updateProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(SET_DRIVER, {
      projectId: info.projectId,
      itemId: await this.itemId(cardId),
      fieldId,
      text: driver,
    });
  }

  async release(cardId: CardId): Promise<void> {
    const info = await this.projectInfo();
    const [viewerData, itemId] = await Promise.all([
      this.request<{ viewer: { id: string; login: string } }>(VIEWER, {}),
      this.itemId(cardId),
    ]);
    // Both are attempted: a failed unassign must not leave the Driver behind, which keeps the card ignored.
    const failures: unknown[] = [];
    try {
      await this.request<{ removeAssigneesFromAssignable: { assignable: { assignees: { totalCount: number } } } }>(REMOVE_ASSIGNEES, {
        issueId: cardId,
        userIds: [viewerData.viewer.id],
      });
    } catch (error) {
      failures.push(error);
    }
    if (info.driverFieldId) {
      try {
        await this.request<{ clearProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(CLEAR_DRIVER, {
          projectId: info.projectId,
          itemId,
          fieldId: info.driverFieldId,
        });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  /**
   * Cards are issues: every read of the project maps each of its issues to its item, watched or not, so a card the
   * dispatcher has seen can be moved even when it is not listed (a spec in Backlog, a sub-card in Ready that
   * autopilot promotes).
   */
  private async itemId(cardId: CardId): Promise<string> {
    const itemId = this.itemIdByIssueId.get(cardId);
    if (!itemId) throw new Error(`GitHub item for issue ${cardId} is not cached; list the project first`);
    return itemId;
  }

  private projectInfo(): Promise<ProjectInfo> {
    this.projectInfoPromise ??= this.request<{
      user: { projectV2: { id: string; fields: { nodes: FieldNode[] } } };
    }>(PROJECT_FIELDS, { login: this.owner, number: this.projectNumber })
      .then((data) => {
        const status = data.user.projectV2.fields.nodes.find((node) => node.options !== undefined && node.name === "Status");
        if (!status?.options) throw new Error(`GitHub project ${this.projectNumber} has no Status field`);
        const driver = data.user.projectV2.fields.nodes.find((node) => node.name === this.driverField);
        return {
          projectId: data.user.projectV2.id,
          statusFieldId: status.id,
          optionIdByName: new Map(status.options.map((option) => [option.name, option.id])),
          driverFieldId: driver?.id ?? null,
          fieldIdByName: new Map(data.user.projectV2.fields.nodes.map((node) => [node.name, node.id])),
        };
      })
      .catch((error: unknown) => {
        this.projectInfoPromise = undefined;
        throw error;
      });
    return this.projectInfoPromise;
  }

  private request<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    return graphqlRequest<T>(this.fetch, this.token, query, variables);
  }
}

/** The conditions every card the dispatcher acts on meets: delegated, in the board's repository. */
function missedCondition(card: Card, repository: string): IgnoredReason | undefined {
  if (!card.delegated) return "not delegated";
  if (card.repository !== repository) return "unwatched repository";
  return undefined;
}

/**
 * Maps one issue onto a card: what its labels say it needs, its parent (the spec it belongs to, with its own needs)
 * and its own sub-cards, with their book states.
 */
function toCard(issue: IssueContent, state: string, stateByIssueId: Map<string, string>, labels: NeedLabels): Card {
  return {
    id: issue.id as CardId,
    key: String(issue.number) as CardKey,
    title: issue.title,
    description: issue.body ?? "",
    state,
    ...cardNeeds(labelNames(issue.labels), labels),
    url: issue.url,
    repository: issue.repository.nameWithOwner as Repository,
    blockedBy: issue.blockedBy.nodes.map((blocker) => ({
      key: String(blocker.number) as CardKey,
      state: stateByIssueId.get(blocker.id) ?? "",
    })),
    parent: toParent(issue.parent, stateByIssueId, labels),
    hasSubCards: issue.subIssues.nodes.length > 0,
  };
}

/**
 * The parent spec of a card, with its key, the state its item holds on the project (none when it is outside it) and
 * what its labels say it needs.
 */
function toParent(parent: IssueContent["parent"], stateByIssueId: Map<string, string>, labels: NeedLabels): Parent | undefined {
  if (!parent) return undefined;
  return {
    id: parent.id as CardId,
    key: String(parent.number) as CardKey,
    state: stateByIssueId.get(parent.id) ?? "",
    ...parentNeeds(labelNames(parent.labels), labels),
  };
}

/** A trigger-state card already owned is left alone; a leftover `Driver` names the dispatcher's own claim. */
function ownership(issue: IssueContent, item: ItemNode): IgnoredReason | undefined {
  if (item.driver?.text) return "Driver present";
  if (issue.assignees.nodes.length > 0) return "assignee present";
  return undefined;
}

/**
 * A GitHub Projects v2 board: its cards are issues of one repository. State names are the project's real
 * (lower-cased) Status options.
 */
export const github: BoardModule = {
  name: "github",
  requiredEnv: ["GITHUB_TOKEN", "GITHUB_OWNER", "GITHUB_REPO", "GITHUB_PROJECT_NUMBER"],
  fromEnv(env) {
    const token = env.GITHUB_TOKEN as string;
    const owner = env.GITHUB_OWNER as string;
    const repo = env.GITHUB_REPO as string;
    const projectNumber = positiveInt(env, "GITHUB_PROJECT_NUMBER");
    const driverField = env.GITHUB_DRIVER_FIELD ?? "Driver";
    const labels = needLabelsFromEnv(env, "ready-for-agent");
    return {
      id: `github:${owner}/projects/${projectNumber}` as BoardId,
      description: `GitHub project #${projectNumber} on ${owner}/${repo}`,
      defaults: { claim: "In progress", success: "In review", done: "Done", waiting: "Ready" },
      labels,
      // The card is an issue of the repository the pull request is opened on.
      cardReference: (card) => `#${card.key}`,
      async open() {
        return { board: new GitHubBoard({ token, owner, repo, projectNumber, driverField, labels }), repository: `${owner}/${repo}` as Repository };
      },
    };
  },
};
