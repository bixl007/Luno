import assert from "node:assert/strict";
import { test } from "node:test";
import { localDatabaseUrl, prisma, withMigratedDatabase } from "../helpers/testDatabase";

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

test("the migrations build the schema on an empty database", () =>
  // --exit-code fails with 2 when the migrated database and the schema differ.
  withMigratedDatabase((url) =>
    prisma(["migrate", "diff", "--from-url", url.href, "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"], url),
  ));
