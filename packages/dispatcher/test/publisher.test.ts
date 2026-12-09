import { describe, expect, it } from "vitest";
import type { Card } from "../src/board.ts";
import { GitHubPublisher } from "../src/publisher.ts";

type Call = { query: string; variables: Record<string, unknown> };

function card(number = 7): Card {
  return {
    id: `issue-${number}`,
    key: String(number),
    title: "Build the thing",
    description: "Details",
    state: "Ready",
    labels: ["ready-for-agent"],
    url: `https://github.com/Sy1v4in/psst/issues/${number}`,
    repository: "Sy1v4in/psst",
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

function publisher(overrides: {
  git?: { calls: string[][]; runGit: (args: string[]) => Promise<string> };
  attempts?: number;
} = {}) {
  const git = overrides.git ?? stubGit(["ok"]);
  const { calls, fetch } = fakeGitHub({ RepoInfo: [repoId], CreatePullRequest: [pullRequest] });
  const sleeps: number[] = [];
  const p = new GitHubPublisher({
    token: "ghp_test",
    owner: "Sy1v4in",
    repo: "psst",
    repoPath: "/repo",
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
});
