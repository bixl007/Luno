import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const folder = "prisma/migrations";

/** The SQL of every migration, oldest first. */
export const migrations = readdirSync(folder, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
  .map((name) => ({ name, sql: readFileSync(`${folder}/${name}/migration.sql`, "utf8") }));

/** An in-process Postgres with the migrations applied. It has one connection, so it cannot show lock waits. */
export async function createTestDb(apply = migrations) {
  const pg = await PGlite.create();
  for (const { sql } of apply) await pg.exec(sql);
  return {
    query: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => (await pg.query<T>(sql, params)).rows,
    /** Empties every table: all of them lead back to "User", and ids start at 1 again. */
    reset: async () => {
      await pg.exec('TRUNCATE "User" RESTART IDENTITY CASCADE');
    },
    /** Runs a script of several statements. */
    exec: async (sql: string) => {
      await pg.exec(sql);
    },
    close: () => pg.close(),
  };
}
