import { cp, mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type SandboxMount = { hostPath: string; sandboxPath: string };
export type SandboxExtras = { mounts: SandboxMount[]; env: Record<string, string> };

/** The vendored skills pool and role manifests, next to the package by default. */
export const defaultSkillsPath = (): string => fileURLToPath(new URL("../skills/", import.meta.url));

/** Reads a role's allowlist of skill names; a missing or malformed manifest is an error. */
export async function loadManifest(skillsPath: string, role: string): Promise<string[]> {
  const file = join(skillsPath, `${role}.json`);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    throw new Error(`No skills manifest for role "${role}" (expected ${file})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Malformed skills manifest ${file}`);
  }
  if (!Array.isArray(parsed) || !parsed.every((name) => typeof name === "string")) {
    throw new Error(`Malformed skills manifest ${file}`);
  }
  return parsed;
}

/** Copies exactly the listed skills (whole directories) into a Claude Code skills home. */
export async function stageSkills(poolPath: string, names: string[], targetDir: string): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  for (const name of names) {
    const source = join(poolPath, name);
    if (!existsSync(source)) throw new Error(`skills/pool has no skill "${name}"`);
    await cp(source, join(targetDir, name), { recursive: true });
  }
}
