import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type GitRunner = (args: string[]) => Promise<string>;

/** Runs git inside a host checkout and returns its stdout; a non-zero exit rejects with git's stderr. */
export function gitRunner(repoPath: string): GitRunner {
  return async (args) => {
    const { stdout } = await execFileAsync("git", args, { cwd: repoPath });
    return stdout;
  };
}

/** `git@host:owner/repo.git`, the scp-like SSH form git accepts without a scheme. */
const SCP_LIKE_REMOTE = /^[^@/\s]+@(?<host>[^:/\s]+):(?<path>[^\s]+)$/;
/** `https://host/owner/repo.git`, `ssh://git@host:22/owner/repo.git` and other scheme URLs. */
const URL_REMOTE = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@\s]*@)?(?<host>[^/:@\s]+)(?::\d+)?\/(?<path>[^\s]+)$/i;
const OWNER_REPO_PATH = /^\/?(?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?\/?$/;
/** The `user:token@` of a scheme URL: a remote may embed a credential, which an error message must never print. */
const URL_USERINFO = /^(?<scheme>[a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i;

/** Where the checkout's origin remote lives: the host it is served from, and the repository on it. */
export type OriginRemote = { host: string; owner: string; repo: string };

/**
 * The checkout's origin remote. Agent branches are pushed there, so it decides where work is published; a Linear
 * card carries no repository of its own, so its work lands in the repository REPO_PATH was cloned from.
 */
export async function originRemote(runGit: GitRunner): Promise<OriginRemote> {
  let url: string;
  try {
    url = (await runGit(["remote", "get-url", "origin"])).trim();
  } catch (error) {
    throw new Error(`could not read the origin remote of REPO_PATH: ${error instanceof Error ? error.message : String(error)}`);
  }
  const remote = (SCP_LIKE_REMOTE.exec(url) ?? URL_REMOTE.exec(url))?.groups;
  const path = OWNER_REPO_PATH.exec(remote?.path ?? "")?.groups;
  const [host, owner, repo] = [remote?.host, path?.owner, path?.repo];
  if (!host || !owner || !repo) {
    throw new Error(`the origin remote of REPO_PATH does not name an owner/repo repository: ${url.replace(URL_USERINFO, "$<scheme>")}`);
  }
  return { host: host.toLowerCase(), owner, repo };
}
