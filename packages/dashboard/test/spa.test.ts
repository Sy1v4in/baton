import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dashboard } from "./helpers.ts";

const INDEX = "<!doctype html><title>kanban-agents</title>";

let staticDirs: string[] = [];
afterEach(async () => {
  await Promise.all(staticDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  staticDirs = [];
});

/** A built SPA: its index and one asset. */
async function builtSpa(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kanban-spa-"));
  staticDirs.push(dir);
  await writeFile(join(dir, "index.html"), INDEX);
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "assets", "app.js"), "console.log('app')");
  return dir;
}

describe("the SPA", () => {
  it.each(["/", "/runs/acme/menu/MEN-1/1", "/cards/acme/menu/MEN-1"])("is served for its route %s", async (path) => {
    const server = await dashboard({ staticDir: await builtSpa() });

    const response = await server.get(path);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toBe(INDEX);
  });

  it("serves its assets with their content type", async () => {
    const server = await dashboard({ staticDir: await builtSpa() });

    const response = await server.get("/assets/app.js");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(await response.text()).toBe("console.log('app')");
  });

  it.each(["/assets/missing.js", "/elsewhere", "/assets/%2E%2E/%2E%2E/etc/passwd", "/..%2Findex.html"])(
    "answers 404 for %s",
    async (path) => {
      const server = await dashboard({ staticDir: await builtSpa() });

      expect((await server.get(path)).status).toBe(404);
    },
  );

  it("says how to build it when it is not built", async () => {
    const server = await dashboard({ staticDir: join(await builtSpa(), "missing") });

    const response = await server.get("/runs/acme/menu/MEN-1/1");

    expect(response.status).toBe(503);
    expect(await response.text()).toContain("npm run dashboard");
  });
});
