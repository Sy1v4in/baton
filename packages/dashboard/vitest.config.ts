import { defineConfig } from "vitest/config";

// Kept apart from vite.config.ts, whose root is the SPA: the tests drive the server only.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"] },
});
