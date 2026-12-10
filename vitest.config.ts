import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.{ts,tsx}"],
    exclude: ["**/node_modules/**", ".worktrees/**"],
    environment: "node",
  },
});
