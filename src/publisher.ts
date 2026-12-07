import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Card } from "./board.ts";
import type { AgentOutcome, Publisher } from "./dispatcher.ts";
import { graphqlRequest } from "./github/graphql.ts";

const execFileAsync = promisify(execFile);

const REPO_INFO = `
  query RepoInfo($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      id
      defaultBranchRef { name }
    }
  }`;

const CREATE_PULL_REQUEST = `
  mutation CreatePullRequest($repoId: ID!, $baseRefName: String!, $headRefName: String!, $title: String!, $body: String!) {
    createPullRequest(input: {
      repositoryId: $repoId, baseRefName: $baseRefName, headRefName: $headRefName, title: $title, body: $body
    }) { pullRequest { url } }
  }`;

export type GitHubPublisherOptions = {
  token: string;
  owner: string;
  repo: string;
  /** Host checkout whose branch the agent worked on; git commands run inside it. */
  repoPath: string;
  fetch?: typeof fetch;
  runGit?: (args: string[]) => Promise<string>;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Publishes a finished card: pushes the agent's branch through the repository's existing remote and
 * opens a pull request referencing the card as "Part of #N" (never closing the issue). Runs host-side
 * only, so the sandbox never sees credentials; transient failures are retried with backoff.
 */
export class GitHubPublisher implements Publisher {
  private readonly token: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly fetch: typeof fetch;
  private readonly runGit: (args: string[]) => Promise<string>;
  private readonly attempts: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private repoInfoPromise?: Promise<{ id: string; defaultBranchName: string }>;

  constructor(options: GitHubPublisherOptions) {
    this.token = options.token;
    this.owner = options.owner;
    this.repo = options.repo;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.runGit = options.runGit ?? gitRunner(options.repoPath);
    this.attempts = options.attempts ?? 3;
    this.sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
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
    const body = card.description ? `${card.description}\n\nPart of #${card.key}` : `Part of #${card.key}`;
    const data = await graphqlRequest<{ createPullRequest: { pullRequest: { url: string } } }>(
      this.fetch,
      this.token,
      CREATE_PULL_REQUEST,
      { repoId: repo.id, baseRefName: repo.defaultBranchName, headRefName, title: card.title, body },
    );
    return data.createPullRequest.pullRequest.url;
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

async function withRetries<T>(fn: () => Promise<T>, attempts: number, sleep: (ms: number) => Promise<void>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await sleep(backoffMs(attempt));
    }
  }
  throw lastError;
}

function backoffMs(attempt: number): number {
  return Math.min(500 * 2 ** attempt, 10_000);
}

function gitRunner(repoPath: string): (args: string[]) => Promise<string> {
  return async (args) => {
    const { stdout } = await execFileAsync("git", args, { cwd: repoPath });
    return stdout;
  };
}
