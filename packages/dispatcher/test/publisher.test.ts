import { describe, expect, it } from "vitest";
import type { CardKey, Repository } from "@baton/dispatcher-records";
import type { Card, CardId } from "../src/board.ts";
import { BOARD_MODULES } from "../src/boards/index.ts";
import { GitHubPublisher, openPublishing } from "../src/publisher.ts";

type Call = { query: string; variables: Record<string, unknown> };

function card(number = 7): Card {
  return {
    id: `issue-${number}` as CardId,
    key: String(number) as CardKey,
    title: "Build the thing",
    description: "Details",
    state: "Ready",
    delegated: true,
    autopilot: false,
    target: "local",
    url: `https://github.com/Sy1v4in/psst/issues/${number}`,
    repository: "Sy1v4in/psst" as Repository,
    blockedBy: [],
    hasSubCards: false,
  };
}

const outcome = {
  status: "done" as const,
  summary: "Did the work.",
  branch: "agent/7",
  commits: ["0123456789abcdef"],
};

const repoId = { data: { repository: { id: "R_psst", defaultBranchRef: { name: "main" } } } };
const pullRequest = { data: { createPullRequest: { pullRequest: { id: "PR_1", url: "https://github.com/Sy1v4in/psst/pull/9", number: 9 } } } };
const noPullRequest = { data: { repository: { pullRequests: { nodes: [] } } } };
const openPullRequest = {
  data: { repository: { pullRequests: { nodes: [{ url: "https://github.com/Sy1v4in/psst/pull/42" }] } } },
};

function fakeGitHub(answers: Record<string, unknown[]>) {
  const calls: Call[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ query, variables });
    const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "";
    const answer = answers[operation]?.shift();
    if (answer === undefined) throw new Error(`Unexpected operation ${operation}`);
    return new Response(JSON.stringify(answer), { status: 200 });
  };
  return { calls, fetch };
}

function stubGit(results: (string | Error)[]) {
  const calls: string[][] = [];
  const runGit = async (args: string[]) => {
    calls.push(args);
    const next = results.shift();
    if (next instanceof Error) throw next;
    return next ?? "";
  };
  return { calls, runGit };
}

/** The reference a GitHub board gives its cards, which every test below publishes from unless it names another. */
const issueReference = (card: Card) => `#${card.key}`;

function publisher(overrides: {
  git?: { calls: string[][]; runGit: (args: string[]) => Promise<string> };
  attempts?: number;
  cardReference?: (card: Card) => string;
} = {}) {
  const git = overrides.git ?? stubGit(["ok"]);
  const { calls, fetch } = fakeGitHub({ RepoInfo: [repoId], FindPullRequest: [noPullRequest], CreatePullRequest: [pullRequest] });
  const sleeps: number[] = [];
  const p = new GitHubPublisher({
    token: "ghp_test",
    owner: "Sy1v4in",
    repo: "psst",
    repoPath: "/repo",
    cardReference: overrides.cardReference ?? issueReference,
    fetch,
    runGit: git.runGit,
    attempts: overrides.attempts,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { p, git, calls, sleeps };
}

describe("GitHubPublisher", () => {
  it("pushes the branch and opens the pull request, returning its url", async () => {
    const { p, git, calls } = publisher();

    const result = await p.publish(card(), outcome);

    expect(result).toEqual({ url: "https://github.com/Sy1v4in/psst/pull/9" });
    expect(git.calls).toEqual([["push", "-u", "origin", "agent/7"]]);
    const create = calls.find((call) => call.query.includes("CreatePullRequest"));
    expect(create?.variables).toEqual({
      repoId: "R_psst",
      baseRefName: "main",
      headRefName: "agent/7",
      title: "Build the thing",
      body: "Details\n\nPart of #7",
    });
  });

  it("retries transient push failures with backoff and succeeds", async () => {
    const { p, git, sleeps } = publisher({ git: stubGit([new Error("connection reset"), new Error("timeout"), "ok"]) });

    const result = await p.publish(card(), outcome);

    expect(result).toEqual({ url: "https://github.com/Sy1v4in/psst/pull/9" });
    expect(git.calls).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[0] ?? 0).toBeGreaterThan(0);
    expect(sleeps[1] ?? 0).toBeGreaterThan(sleeps[0] ?? 0);
  });

  it("gives up after the bounded attempts and rejects", async () => {
    const { p, git } = publisher({ git: stubGit([new Error("boom"), new Error("boom")]), attempts: 2 });

    await expect(p.publish(card(), outcome)).rejects.toThrow("boom");
    expect(git.calls).toHaveLength(2);
  });

  it("names the card the way its board references it", async () => {
    const linearCard = { ...card(), key: "MEN-7" as CardKey };
    const linearReference = BOARD_MODULES.linear.fromEnv({ LINEAR_API_KEY: "lin_api_test" }).cardReference;
    const { p, calls } = publisher({ cardReference: linearReference });

    await p.publish(linearCard, outcome);

    const create = calls.find((call) => call.query.includes("CreatePullRequest"));
    expect(create?.variables.body).toBe("Details\n\nPart of MEN-7");
  });

  it("returns the pull request already open for the branch instead of creating another", async () => {
    const git = stubGit(["ok"]);
    const { calls, fetch } = fakeGitHub({ RepoInfo: [repoId], FindPullRequest: [openPullRequest] });
    const p = new GitHubPublisher({
      token: "ghp_test",
      owner: "Sy1v4in",
      repo: "psst",
      repoPath: "/repo",
      cardReference: issueReference,
      fetch,
      runGit: git.runGit,
      sleep: async () => {},
    });

    const result = await p.publish(card(), outcome);

    expect(result).toEqual({ url: "https://github.com/Sy1v4in/psst/pull/42" });
    expect(calls.some((call) => call.query.includes("CreatePullRequest"))).toBe(false);
    const find = calls.find((call) => call.query.includes("FindPullRequest"));
    expect(find?.variables).toEqual({ owner: "Sy1v4in", name: "psst", headRefName: "agent/7" });
  });
});

/** A host checkout whose origin remote is `url`, read once when publishing is opened. */
function originAt(url: string) {
  return stubGit([`${url}\n`]);
}

describe("openPublishing", () => {
  it("publishes pull requests on the GitHub repository the checkout's origin names", async () => {
    const publishing = await openPublishing({
      repoPath: "/repo",
      githubToken: "ghp_test",
      cardReference: issueReference,
      runGit: originAt("git@github.com:acme/menu.git").runGit,
    });

    expect(publishing.publisher).toBeInstanceOf(GitHubPublisher);
    expect(publishing.description).toBe("Publishing pull requests on acme/menu");
  });

  it("publishes nothing on a GitHub repository without GITHUB_TOKEN, and says so", async () => {
    const publishing = await openPublishing({
      repoPath: "/repo",
      cardReference: issueReference,
      runGit: originAt("https://github.com/acme/menu.git").runGit,
    });

    expect(publishing.publisher).toBeUndefined();
    expect(publishing.description).toBe("Publishing off: GITHUB_TOKEN is unset for acme/menu on github.com");
  });

  it("publishes nothing on a host other than GitHub, and says so", async () => {
    const publishing = await openPublishing({
      repoPath: "/repo",
      githubToken: "ghp_test",
      cardReference: issueReference,
      runGit: originAt("git@gitlab.com:acme/menu.git").runGit,
    });

    expect(publishing.publisher).toBeUndefined();
    expect(publishing.description).toBe("Publishing off: acme/menu is on gitlab.com, only github.com is supported");
  });
});
