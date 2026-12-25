import { mock } from "node:test";
import * as server from "next/server";
import type { RunEvent } from "@/lib/engine/types";
import { createTestDb } from "./pglite";
import { mockServerDeps, request } from "./routes";

/**
 * Fakes Clerk, puts a PGlite database (`db`) behind the app's Prisma client, and holds back what routes leave for after their answer. Call
 * it before importing a route. `background()` runs what was left, and what that leaves in turn, and waits for it.
 */
export function mockRunServer() {
  const ready = createTestDb();
  const pg = {
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => (await ready).query<T>(sql, params),
    reset: async () => (await ready).reset(),
    close: async () => (await ready).close(),
  };
  const deps = mockServerDeps({
    $queryRawUnsafe: (sql: string, ...params: unknown[]) => pg.query(sql, params),
    user: {
      findUnique: async ({ where }: any) => (await pg.query(`SELECT * FROM "User" WHERE id = $1`, [where.id]))[0] ?? null,
      findUniqueOrThrow: async ({ where }: any) => (await pg.query(`SELECT * FROM "User" WHERE id = $1`, [where.id]))[0],
      createMany: async ({ data }: any) => {
        for (const { id, email } of data) await pg.query(`INSERT INTO "User" (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, email]);
      },
    },
    chat: {
      findUnique: async ({ where }: any) => (await pg.query(`SELECT * FROM "Chat" WHERE id = $1`, [where.id]))[0] ?? null,
      delete: async ({ where }: any) => void (await pg.query(`DELETE FROM "Chat" WHERE id = $1`, [where.id])),
    },
  });

  const left: (Promise<unknown> | (() => unknown))[] = [];
  mock.module("next/server", { exports: { ...server, after: (task: Promise<unknown> | (() => unknown)) => void left.push(task) } });
  return {
    ...deps,
    db: pg,
    left,
    background: async () => {
      while (left.length) await Promise.all(left.splice(0).map((task) => (typeof task === "function" ? task() : task)));
    },
  };
}

/** The second argument Next.js gives a route under `[id]`. */
export const withId = (id: string) => ({ params: Promise.resolve({ id }) });

export const eventsRequest = (id: string, query = "", headers: Record<string, string> = {}) => request("GET", `/api/runs/${id}/events${query}`, undefined, headers);

/** The events of a Server-Sent Events text, and the comments in it. */
export function parseSse(text: string) {
  const blocks = text.split("\n\n").filter(Boolean).map((block) => block.split("\n"));
  const events = blocks.flatMap((lines) => {
    const field = (name: string) => lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
    return field("data") === undefined ? [] : [{ seq: Number(field("id")), ...JSON.parse(field("data")!) }];
  });
  return { events, comments: blocks.flat().filter((line) => line.startsWith(":")) };
}

/** Reads a Server-Sent Events response as it arrives. */
export function listen(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const events = () => parseSse(text.slice(0, text.lastIndexOf("\n\n") + 2)).events as RunEvent[];
  return {
    events,
    /** Reads on until `enough`, or without it until the server closes the stream. */
    until: async (enough: (events: RunEvent[]) => boolean = () => false): Promise<RunEvent[]> => {
      while (!enough(events())) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      return events();
    },
    leave: () => reader.cancel(),
  };
}
