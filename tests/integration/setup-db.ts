import { execFileSync } from "node:child_process";
import pg from "pg";
import type { TestProject } from "vitest/node";

/** Creates an empty database for each test run and applies the real migrations to it. */
export default async function setup({ config }: TestProject) {
  const TEST_DATABASE_URL = String(config.env.TEST_DATABASE_URL);
  const url = new URL(TEST_DATABASE_URL);
  const name = url.pathname.slice(1);
  if (!name.endsWith("_test")) throw new Error("The test database name must end in _test, because it is dropped");
  url.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "pipe",
  });
}
