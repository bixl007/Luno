import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { databaseUrl } from "@/lib/db/connection";

const parameters = (url: string) => Object.fromEntries(new URL(databaseUrl(url)!).searchParams);

test("a Neon address always checks the server's certificate and name, whatever it asked for", () => {
  for (const asked of ["", "?sslmode=require", "?sslmode=verify-full", "?sslmode=disable&sslaccept=accept_invalid_certs", "?sslmode=prefer&sslmode=disable"]) {
    for (const host of ["ep-a-1-pooler.eu-central-1.aws.neon.tech", "EP-A-1.Neon.Tech:5432", "ep-a-1.neon.tech."]) {
      assert.deepEqual(parameters(`postgresql://u:p@${host}/db${asked}`), { sslmode: "require", sslaccept: "strict", connect_timeout: "15", pool_timeout: "20" }, host + asked);
    }
  }
  // Prisma prefers a host given as a parameter.
  assert.equal(parameters("postgresql://u:p@localhost/db?host=ep-a.neon.tech").sslaccept, "strict");
});

test("the rest of a Neon address is kept, including chosen timeouts and a password with special characters", () => {
  const url = new URL(databaseUrl("postgresql://u%40x:p%2Fa%3Fb@ep-a.neon.tech/db?channel_binding=require&schema=app&connect_timeout=30&pool_timeout=40")!);

  assert.deepEqual([url.username, url.password, url.pathname], ["u%40x", "p%2Fa%3Fb", "/db"]);
  assert.deepEqual(Object.fromEntries(url.searchParams), { channel_binding: "require", schema: "app", connect_timeout: "30", pool_timeout: "40", sslmode: "require", sslaccept: "strict" });
});

test("other hosts, a missing address and one that cannot be read are left as they are", () => {
  for (const url of ["postgresql://u:p@localhost:5432/db?schema=public", "postgresql://u:p@ep-a.neon.tech.example.com/db", "postgresql://u:p@localhost/db?host=ep-a.neon.tech.example.com", "postgresql://u:p@myneon.tech/db", "not an address", "", undefined]) {
    assert.equal(databaseUrl(url), url);
  }
});

test("the app's client connects to the checked address", async () => {
  const made: { datasourceUrl?: string }[] = [];
  mock.module("../../../src/generated/prisma", { exports: { PrismaClient: class { constructor(options: object) { made.push(options); } } } });
  process.env.DATABASE_URL = "postgresql://u:p@ep-a.neon.tech/db";

  await import("@/lib/db/prisma");

  assert.deepEqual(made, [{ datasourceUrl: databaseUrl(process.env.DATABASE_URL) }]);
});
