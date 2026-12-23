import path from "node:path";
import { defineConfig } from "vitest/config";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://flow:flow@127.0.0.1:5544/flow_test";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    unstubEnvs: true,
    projects: [
      { extends: true, test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: "tests/integration/setup-db.ts",
          env: { TEST_DATABASE_URL, DATABASE_URL: TEST_DATABASE_URL, ENCRYPTION_KEY: "test-only-key" },
          testTimeout: 20_000,
          // The files share one database.
          fileParallelism: false,
        },
      },
      {
        // Needs a production build. Starts the app and Inngest, so files run one at a time.
        extends: true,
        test: {
          name: "e2e",
          include: ["tests/e2e/**/*.test.ts"],
          testTimeout: 180_000,
          hookTimeout: 90_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
