import { mock } from "node:test";
import { NextRequest } from "next/server";
import { readNdjson, type StreamEvent } from "../../src/lib/http/ndjson";
import { createFakeDb } from "./db";

/**
 * Replaces Clerk and the Prisma client with fakes. Call it at the top of a route test file, before importing the route:
 * module mocks only affect modules loaded afterwards.
 */
export function mockServerDeps() {
  const db = createFakeDb();
  const session = { userId: null as string | null };
  const deletedAccounts: string[] = [];
  const clerk = { failWith: null as Error | null, lookups: 0 };
  const users = {
    getUser: async (id: string) => {
      clerk.lookups++;
      if (clerk.failWith) throw clerk.failWith;
      if (deletedAccounts.includes(id)) throw Object.assign(new Error("Not Found"), { status: 404 });
      return { id };
    },
    deleteUser: async (id: string) => {
      if (clerk.failWith) throw clerk.failWith;
      deletedAccounts.push(id);
    },
  };
  mock.module("@clerk/nextjs/server", { exports: { getAuth: () => ({ userId: session.userId }), clerkClient: async () => ({ users }) } });
  mock.module("../../src/lib/db/prisma", { exports: { default: db.prisma } });
  return {
    db,
    /** Clerk accounts deleted so far. */
    deletedAccounts,
    /** Set `clerk.failWith` to make every Clerk call fail; `clerk.lookups` counts the accounts looked up. */
    clerk,
    /** Signs requests in as this user, or signs out with `null`. */
    signInAs: (userId: string | null) => {
      session.userId = userId;
    },
  };
}

export function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(new URL(path, "http://localhost"), {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Reads every event of a streamed response. */
export async function readEvents(res: Response): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  await readNdjson(res, (event) => events.push(event));
  return events;
}

/** Text of every `delta` event, in order. */
export const deltasOf = (events: StreamEvent[]) => events.flatMap((e) => (e.type === "delta" ? [e.text] : []));
