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
