import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

/** The test database URL, refused unless it points at this machine: these tests create and drop databases. */
function localDatabaseUrl(value = process.env.TEST_DATABASE_URL): URL {
  const url = value ? new URL(value) : undefined;
  // A `?host=` parameter overrides the host in the URL, so it is refused too.
  if (!url || !["localhost", "127.0.0.1"].includes(url.hostname) || url.searchParams.has("host")) {
    throw new Error("TEST_DATABASE_URL must be set to a Postgres on localhost or 127.0.0.1");
  }
  return url;
}

function prisma(args: string[], databaseUrl: URL, input?: string) {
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

test("only a database on this machine is accepted", () => {
  for (const url of ["postgresql://u:p@localhost:5432/db", "postgresql://u:p@127.0.0.1/db?schema=public"]) {
    assert.equal(localDatabaseUrl(url).href, url);
  }
  for (const url of [
    "",
    "postgresql://u:p@db.example.com:5432/db",
    "postgresql://u:p@localhost.example.com/db",
    "postgresql://u:p@localhost/db?host=db.example.com",
  ]) {
    assert.throws(() => localDatabaseUrl(url), /TEST_DATABASE_URL/, url);
  }
});

test("the migrations build the schema on an empty database", () => {
  const server = localDatabaseUrl();
  // A database of its own, so the run starts empty and leaves the one in the URL alone.
  const database = new URL(server);
  database.pathname = `/migrations_${process.pid}`;
  const admin = (sql: string) => prisma(["db", "execute", "--url", server.href, "--stdin"], server, sql);

  admin(`CREATE DATABASE migrations_${process.pid}`);
  try {
    prisma(["migrate", "deploy"], database);
    // --exit-code fails with 2 when the migrated database and the schema differ.
    prisma(
      ["migrate", "diff", "--from-url", database.href, "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"],
      database,
    );
  } finally {
    admin(`DROP DATABASE migrations_${process.pid}`);
  }
});
