import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestDb } from "../helpers/pglite";
import { withMigratedDatabase } from "../helpers/testDatabase";

test("db gives the same rows as PGlite, on which the engine is tested", () =>
  withMigratedDatabase(async (url) => {
    process.env.DATABASE_URL = url.href; // read by the app's client, which is loaded next
    const { db } = await import("@/lib/db/sql");
    const { default: client } = await import("@/lib/db/prisma");
    const pglite = await createTestDb();
    try {
      const json = JSON.stringify({ text: 'a "b" \\ 😀', list: [1, null], big: 1.5 });
      const queries: [string, unknown[]?][] = [
        [`SELECT 1 AS one, true AS yes, NULL AS nothing`],
        [`SELECT $1::text AS t, $2::int AS i, $3::jsonb AS j, $4::boolean AS b, $5::int AS n, $6::text AS nt, $7::jsonb AS nj`, ["it's; --", 7, json, false, null, null, null]],
        [`SELECT $1::text || '!' AS digits, $2::int + $2::int AS twice`, ["007", 20]],
        [`SELECT '2026-03-01 22:00:00.123Z'::timestamptz(3) AS at, '2026-03-01'::date AS day`],
        [`INSERT INTO "User" (id, email) VALUES ($1::text, $2::text) RETURNING id, username`, ["ann", "ann@example.com"]],
        [`WITH changed AS (UPDATE "User" SET preferences = $2::jsonb WHERE id = $1::text RETURNING id) SELECT count(*)::int AS n FROM changed`, ["ann", json]],
        [`SELECT id, preferences FROM "User" WHERE id = $1::text`, ["ann"]],
        [`UPDATE "User" SET username = 'a' WHERE id = 'nobody'`],
      ];
      for (const [sql, params] of queries) {
        const rows = await db.query(sql, params);
        assert.deepEqual(rows, await pglite.query(sql, params), sql);
      }
      // A statement runs even when nothing waits for its result.
      void db.query(`INSERT INTO "User" (id, email) VALUES ('bob', 'bob@example.com')`);
      for (const until = Date.now() + 5000; !(await db.query(`SELECT id FROM "User" WHERE id = 'bob'`)).length; ) {
        assert.ok(Date.now() < until, "the insert never ran");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await assert.rejects(db.query(`INSERT INTO "User" (id, email) VALUES ('ann', 'b')`));
    } finally {
      await pglite.close();
      await client.$disconnect();
    }
  }));
