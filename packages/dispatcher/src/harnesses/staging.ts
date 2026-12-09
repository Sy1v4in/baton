import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A disposable host dir a harness redirects its config home to; the sandbox mounts it read-write. */
export type ConfigHome = { root: string; dispose(): Promise<void> };

/** Sandboxes mount by resolved host path, so the root is realpath'd (macOS tmp is a symlink). */
export async function createConfigHome(): Promise<ConfigHome> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kanban-harness-")));
  return { root, dispose: () => rm(root, { recursive: true, force: true }) };
}

/** Creates a config home and fills it, removing it again if filling fails so no staging leaks. */
export async function stageConfigHome(fill: (root: string) => Promise<void>): Promise<ConfigHome> {
  const home = await createConfigHome();
  try {
    await fill(home.root);
  } catch (error) {
    await home.dispose();
    throw error;
  }
  return home;
}

/** Copies exactly the listed pool entries (whole directories, node_modules included) into a target dir. */
export async function copyPoolEntries(
  poolPath: string,
  names: readonly string[],
  targetDir: string,
  kind: "skill" | "extension",
): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  for (const name of names) {
    const source = join(poolPath, name);
    if (!existsSync(source)) throw new Error(`${kind}s/pool has no ${kind} "${name}"`);
    await cp(source, join(targetDir, name), { recursive: true });
  }
}

/** Writes named files under a dir (config seeds a harness reads from its config home). */
export async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
}

/** One line of a harness's output as JSON, or undefined when it is not JSON (a log line, a truncated write). */
export function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
