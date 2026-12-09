import { type GitRunner, gitRunner } from "./git.ts";

/** The ref every new agent branch forks from, and how to bring it up to date before agents start. */
export type BaseRef = {
  ref: string;
  refresh(): Promise<void>;
};

/**
 * `origin/<branch>`, refreshed by fetching that branch from the remote. The explicit refspec writes the
 * remote-tracking ref even in a bare clone that has no fetch refspec configured, and the fetch never
 * touches the branch checked out in the host repository, which may hold someone's local work.
 */
export function remoteBase(repoPath: string, branch: string, runGit: GitRunner = gitRunner(repoPath)): BaseRef {
  return {
    ref: `origin/${branch}`,
    async refresh() {
      try {
        await runGit(["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
      } catch (error) {
        throw new Error(`could not fetch the base branch origin/${branch}: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
  };
}
