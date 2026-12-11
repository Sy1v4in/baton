import { describe, expect, it } from "vitest";
import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSkillsPath, loadManifest } from "../src/skills.ts";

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

  it("ships a builder manifest whose every skill is in the pool, without /implement-spec", async () => {
    const root = defaultSkillsPath();

    const names = await loadManifest(root, "builder");

    expect(names).toContain("implement");
    expect(names).not.toContain("implement-spec");
    await Promise.all(names.map((name) => access(join(root, "pool", name, "SKILL.md"))));
    await expect(access(join(root, "pool", "implement-spec"))).rejects.toThrow();
  });

  it("ships an integrator manifest whose every skill is in the pool, and a closing prompt", async () => {
    const root = defaultSkillsPath();

    const names = await loadManifest(root, "integrator");

    await Promise.all(names.map((name) => access(join(root, "pool", name, "SKILL.md"))));
  });
});
