import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The git fixtures must not inherit the operator's git config: a global `commit.gpgsign` with a hardware key
    // makes `git commit` fail at random ("Couldn't sign message"), and url rewrites or hooks would change what the
    // tests exercise. Every git the tests run, theirs and the code's, reads no global or system config.
    env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  },
});
