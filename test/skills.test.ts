import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { loadManifest, stageSkills } from "../src/skills.ts";

/** A fake skills root: pool/<name>/SKILL.md (+ a sibling file) and one manifest listing "a" and "c". */
async function fixtureSkills(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "skills-test-"));
  for (const name of ["a", "b", "c"]) {
    const dir = join(root, "pool", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `# ${name}\n`);
    await writeFile(join(dir, "extra.md"), "sibling\n");
  }
  await writeFile(join(root, "builder.json"), JSON.stringify(["a", "c"]));
  return root;
}

describe("skills", () => {
  it("loads a role's manifest as an allowlist", async () => {
    const root = await fixtureSkills();

    const names = await loadManifest(root, "builder");

    expect(names).toEqual(["a", "c"]);
    await rm(root, { recursive: true, force: true });
  });

  it("fails on a manifest that does not exist", async () => {
    const root = await fixtureSkills();

    await expect(loadManifest(root, "ghost")).rejects.toThrow('No skills manifest for role "ghost"');
    await rm(root, { recursive: true, force: true });
  });

  it("fails on a malformed manifest", async () => {
    const root = await fixtureSkills();
    await writeFile(join(root, "ghost.json"), "{not json");

    await expect(loadManifest(root, "ghost")).rejects.toThrow("Malformed skills manifest");
    await rm(root, { recursive: true, force: true });
  });

  it("stages exactly the listed skills, sibling files included", async () => {
    const root = await fixtureSkills();
    const target = join(root, "staged", ".claude", "skills");

    await stageSkills(join(root, "pool"), ["a", "c"], target);

    expect(existsSync(join(target, "a", "SKILL.md"))).toBe(true);
    expect(existsSync(join(target, "a", "extra.md"))).toBe(true);
    expect(existsSync(join(target, "c", "SKILL.md"))).toBe(true);
    expect(existsSync(join(target, "b"))).toBe(false);
    await rm(root, { recursive: true, force: true });
  });

  it("fails on a skill the pool does not have", async () => {
    const root = await fixtureSkills();

    await expect(stageSkills(join(root, "pool"), ["a", "nope"], join(root, "out"))).rejects.toThrow(
      'skills/pool has no skill "nope"',
    );
    await rm(root, { recursive: true, force: true });
  });
});
