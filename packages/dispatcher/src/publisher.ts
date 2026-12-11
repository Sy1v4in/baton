import type { Card } from "./board.ts";
import type { AgentOutcome, Publisher } from "./dispatcher.ts";
import { graphqlRequest } from "./github/graphql.ts";
import { type GitRunner, gitRunner, originRemote } from "./git.ts";
import { type Sleep, sleepFor, withRetries } from "./retries.ts";

const REPO_INFO = `
  query RepoInfo($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      id
      defaultBranchRef { name }
    }
  }`;

const FIND_PULL_REQUEST = `
  query FindPullRequest($owner: String!, $name: String!, $headRefName: String!) {
    repository(owner: $owner, name: $name) {
      pullRequests(headRefName: $headRefName, states: OPEN, first: 1) { nodes { url } }
    }
  }`;

const CREATE_PULL_REQUEST = `
  mutation CreatePullRequest($repoId: ID!, $baseRefName: String!, $headRefName: String!, $title: String!, $body: String!) {
    createPullRequest(input: {
      repositoryId: $repoId, baseRefName: $baseRefName, headRefName: $headRefName, title: $title, body: $body
    }) { pullRequest { url } }
  }`;

/** How a pull request names the card so its board links the two; the board supplies it. */
export type CardReference = (card: Card) => string;

export type GitHubPublisherOptions = {
  token: string;
  owner: string;
  repo: string;
  /** Host checkout whose branch the agent worked on; git commands run inside it. */
  repoPath: string;
  cardReference: CardReference;
  fetch?: typeof fetch;
  runGit?: (args: string[]) => Promise<string>;
  attempts?: number;
  sleep?: Sleep;
};

/**
 * Publishes a finished card: pushes the agent's branch through the repository's existing remote and
 * opens a pull request referencing the card as "Part of <reference>" (never closing it). Runs host-side
 * only, so the sandbox never sees credentials; transient failures are retried with backoff.
 */
export class GitHubPublisher implements Publisher {
  private readonly token: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly cardReference: CardReference;
  private readonly fetch: typeof fetch;
  private readonly runGit: (args: string[]) => Promise<string>;
  private readonly attempts: number;
  private readonly sleep: Sleep;
  private repoInfoPromise?: Promise<{ id: string; defaultBranchName: string }>;

  constructor(options: GitHubPublisherOptions) {
    this.token = options.token;
    this.owner = options.owner;
    this.repo = options.repo;
    this.cardReference = options.cardReference;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.runGit = options.runGit ?? gitRunner(options.repoPath);
    this.attempts = options.attempts ?? 3;
    this.sleep = options.sleep ?? sleepFor;
  }

  async publish(card: Card, outcome: AgentOutcome): Promise<{ url: string }> {
    return withRetries(
      async () => {
        await this.runGit(["push", "-u", "origin", outcome.branch]);
        const url = await this.createPullRequest(card, outcome.branch);
        return { url };
      },
      this.attempts,
      this.sleep,
    );
  }

  private async createPullRequest(card: Card, headRefName: string): Promise<string> {
    const repo = await this.repoInfo();
    // Opening a pull request for a branch that already has one open returns it, so re-dispatching a card (or
    // reopening a spec) updates its pull request instead of failing on a duplicate head branch.
    const existing = await this.findPullRequest(headRefName);
    if (existing) return existing;
    const partOf = `Part of ${this.cardReference(card)}`;
    const body = card.description ? `${card.description}\n\n${partOf}` : partOf;
    const data = await graphqlRequest<{ createPullRequest: { pullRequest: { url: string } } }>(
      this.fetch,
      this.token,
      CREATE_PULL_REQUEST,
      { repoId: repo.id, baseRefName: repo.defaultBranchName, headRefName, title: card.title, body },
    );
    return data.createPullRequest.pullRequest.url;
  }

  private async findPullRequest(headRefName: string): Promise<string | null> {
    const data = await graphqlRequest<{ repository: { pullRequests: { nodes: { url: string }[] } } }>(
      this.fetch,
      this.token,
      FIND_PULL_REQUEST,
      { owner: this.owner, name: this.repo, headRefName },
    );
    return data.repository.pullRequests.nodes[0]?.url ?? null;
  }

  private repoInfo(): Promise<{ id: string; defaultBranchName: string }> {
    this.repoInfoPromise ??= graphqlRequest<{ repository: { id: string; defaultBranchRef: { name: string } | null } }>(
      this.fetch,
      this.token,
      REPO_INFO,
      { owner: this.owner, name: this.repo },
    )
      .then((data) => ({ id: data.repository.id, defaultBranchName: data.repository.defaultBranchRef?.name ?? "main" }))
      .catch((error: unknown) => {
        this.repoInfoPromise = undefined;
        throw error;
      });
    return this.repoInfoPromise;
  }
}

const GITHUB_HOST = "github.com";

/** How the dispatcher publishes finished work, said in the startup log; no publisher means runs publish nothing. */
export type Publishing = { publisher?: Publisher; description: string };

export type PublishingOptions = {
  /** Host checkout the agent branches are pushed from; its origin remote decides where they are published. */
  repoPath: string;
  /** The credential of a GitHub-hosted origin (`GITHUB_TOKEN`); without it nothing is published. */
  githubToken?: string;
  cardReference: CardReference;
  runGit?: GitRunner;
};

/**
 * Publishing follows the repository host, not the board: agent branches are pushed to the checkout's origin, so the
 * pull request is opened there too. Only github.com publishes today; any other host, or a missing token, publishes
 * nothing rather than failing startup.
 */
export async function openPublishing(options: PublishingOptions): Promise<Publishing> {
  const runGit = options.runGit ?? gitRunner(options.repoPath);
  const origin = await originRemote(runGit);
  const repository = `${origin.owner}/${origin.repo}`;
  if (origin.host !== GITHUB_HOST) return { description: `Publishing off: ${repository} is on ${origin.host}, only ${GITHUB_HOST} is supported` };
  if (!options.githubToken) return { description: `Publishing off: GITHUB_TOKEN is unset for ${repository} on ${GITHUB_HOST}` };
  const publisher = new GitHubPublisher({
    token: options.githubToken,
    owner: origin.owner,
    repo: origin.repo,
    repoPath: options.repoPath,
    cardReference: options.cardReference,
    runGit,
  });
  return { publisher, description: `Publishing pull requests on ${repository}` };
}
