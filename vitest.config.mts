import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only this project's own tests. Without this, vitest also sweeps
    // .claude/worktrees/, which is gitignored scratch space, and reports
    // failures from stale copies of the suite that are not part of Assentry.
    include: ["test/**/*.test.ts"],
    globalSetup: "./test/globalSetup.ts",
    setupFiles: ["./test/env.ts"],
    // One shared test database: run files one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
