import { mock } from "node:test";
import { NextRequest } from "next/server";
import { Webhook } from "svix";
import { readNdjson, type StreamEvent } from "../../src/lib/http/ndjson";
import { createFakeDb } from "./db";

export const WEBHOOK_SECRET = `whsec_${Buffer.from("test-secret-key-0123456789").toString("base64")}`;

/**
 * Replaces Clerk and the Prisma client with fakes. Call it at the top of a route test file, before importing the route:
 * module mocks only affect modules loaded afterwards. `prisma` replaces the in-memory client.
 */
export function mockServerDeps(prisma?: object) {
  process.env.CLERK_WEBHOOK_SECRET = WEBHOOK_SECRET;
  const db = createFakeDb();
  const session = { userId: null as string | null };
  const deletedAccounts: string[] = [];
  const clerk = { failWith: null as Error | null, hangs: false, lookups: 0 };
  const users = {
    getUser: async (id: string) => {
      clerk.lookups++;
      if (clerk.hangs) await new Promise(() => {});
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
  mock.module("../../src/lib/db/prisma", { exports: { default: prisma ?? db.prisma } });
  return {
    db,
    /** Clerk accounts deleted so far. */
    deletedAccounts,
    /** `clerk.failWith` makes every Clerk call fail, `clerk.hangs` leaves lookups without an answer, `clerk.lookups` counts them. */
    clerk,
    /** Clerk's users API as the routes see it, to replace one of its calls. */
    clerkUsers: users,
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

/** A webhook request signed the way Clerk (Svix) signs them. `headers` replaces some of its headers. */
export function signedWebhook(event: object, headers: Record<string, string> = {}) {
  const payload = JSON.stringify(event);
  const now = new Date();
  return request("POST", "/api/webhooks/clerk", payload, {
    "svix-id": "msg_1",
    "svix-timestamp": String(Math.floor(now.getTime() / 1000)),
    "svix-signature": new Webhook(WEBHOOK_SECRET).sign("msg_1", now, payload),
    ...headers,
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
