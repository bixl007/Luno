import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

/** The test database URL, refused unless it points at this machine: these tests create and drop databases. */
export function localDatabaseUrl(value = process.env.TEST_DATABASE_URL): URL {
  const url = value ? new URL(value) : undefined;
  // A `?host=` parameter overrides the host in the URL, so it is refused too.
  if (!url || !["localhost", "127.0.0.1"].includes(url.hostname) || url.searchParams.has("host")) {
    throw new Error("TEST_DATABASE_URL must be set to a Postgres on localhost or 127.0.0.1");
  }
  return url;
}

/** Runs the Prisma CLI against `databaseUrl`; a non-zero exit throws with its output. */
export function prisma(args: string[], databaseUrl: URL, input?: string) {
  try {
    execFileSync("npx", ["--no-install", "prisma", ...args], {
      env: { ...process.env, DATABASE_URL: databaseUrl.href },
      input,
      stdio: "pipe",
    });
  } catch (error: any) {
    throw new Error(`prisma ${args.join(" ")} exited with ${error.status}\n${error.stdout}${error.stderr}`);
  }
}

/**
 * Gives `run` the URL of a new, migrated database and drops it afterwards.
 * The database named in TEST_DATABASE_URL is left alone.
 */
export async function withMigratedDatabase(run: (url: URL) => void | Promise<void>) {
  const server = localDatabaseUrl();
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(server);
  url.pathname = `/${name}`;
  const admin = (sql: string) => prisma(["db", "execute", "--url", server.href, "--stdin"], server, sql);

  admin(`CREATE DATABASE ${name}`);
  try {
    prisma(["migrate", "deploy"], url);
    await run(url);
  } finally {
    // FORCE: a test that failed may have left a connection open.
    admin(`DROP DATABASE ${name} WITH (FORCE)`);
  }
}
