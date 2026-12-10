import { describe, expect, it } from "vitest";
import { type GitRunner, originRepository } from "../src/git.ts";

/** A host checkout whose `git remote get-url origin` prints the given URL. */
function checkoutWithOrigin(url: string): GitRunner {
  return async (args) => {
    if (args.join(" ") !== "remote get-url origin") throw new Error(`unexpected git ${args.join(" ")}`);
    return `${url}\n`;
  };
}

describe("originRepository", () => {
  it("reads owner/repo from an SSH origin remote", async () => {
    await expect(originRepository(checkoutWithOrigin("git@github.com:acme/menu.git"))).resolves.toBe("acme/menu");
  });

  it.each([
    "https://github.com/acme/menu.git",
    "https://github.com/acme/menu",
    "https://x-access-token:secret@github.com/acme/menu.git",
    "ssh://git@github.com/acme/menu.git",
  ])("reads owner/repo from the URL remote %s", async (url) => {
    await expect(originRepository(checkoutWithOrigin(url))).resolves.toBe("acme/menu");
  });

  it("names the missing origin remote", async () => {
    const noOrigin: GitRunner = async () => {
      throw new Error("error: No such remote 'origin'");
    };

    await expect(originRepository(noOrigin)).rejects.toThrow(
      "could not read the origin remote of REPO_PATH: error: No such remote 'origin'",
    );
  });

  it.each(["/srv/git/menu.git", "https://github.com/menu.git", "https://gitlab.com/acme/group/menu.git"])(
    "refuses the origin remote %s, which names no owner/repo",
    async (url) => {
      await expect(originRepository(checkoutWithOrigin(url))).rejects.toThrow(
        `the origin remote of REPO_PATH does not name an owner/repo repository: ${url}`,
      );
    },
  );

  it("never prints the credentials of a refused origin remote", async () => {
    const refused = originRepository(checkoutWithOrigin("https://x-access-token:ghp_secret@gitlab.com/acme/group/menu.git"));

    await expect(refused).rejects.toThrow(
      "the origin remote of REPO_PATH does not name an owner/repo repository: https://gitlab.com/acme/group/menu.git",
    );
    await expect(refused).rejects.not.toThrow("ghp_secret");
  });
});
