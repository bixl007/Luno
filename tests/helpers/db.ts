import { createTestDb } from "./pglite";

type Row = Record<string, any>;

/**
 * A small in-memory stand-in for the Prisma client, covering only the calls the API routes make.
 * Timestamps come from a clock that always moves forward, so ordering is testable.
 */
export function createFakeDb() {
  const users = new Map<string, Row>();
  const chats: Row[] = [];
  const messages: Row[] = [];
  let chatSeq = 1;
  let messageSeq = 1;
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 0, 1) + ++tick * 1000);

  const withMessages = (chat: Row, include?: { messages?: boolean }): Row =>
    include?.messages ? { ...chat, messages: messages.filter((m) => m.chatId === chat.id) } : { ...chat };
  const failure = (code: string) => Object.assign(new Error("Fake database error"), { name: "PrismaClientKnownRequestError", code });
  const findChat = (id: number) => chats.find((c) => c.id === id);
  const removeWhere = (rows: Row[], matches: (row: Row) => boolean) => {
    for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i])) rows.splice(i, 1);
  };
  /** Deleting a row also deletes the rows that belong to it, as the database does. */
  const removeChats = (matches: (chat: Row) => boolean) => {
    removeWhere(messages, (m) => matches(findChat(m.chatId)!));
    removeWhere(chats, matches);
  };

  let postgres: ReturnType<typeof createTestDb> | undefined;

  const prisma = {
    /** Runs SQL that only reads, on a real database that is given these rows first. */
    $queryRawUnsafe: async (sql: string, ...params: unknown[]) => {
      const db = await (postgres ??= createTestDb());
      await db.reset();
      const people = new Set([...users.keys(), ...chats.map((c) => c.userId), ...messages.map((m) => m.userId)]);
      await db.query(`INSERT INTO "User" (id, email) SELECT id, id FROM jsonb_array_elements_text($1::jsonb) id`, [JSON.stringify([...people])]);
      const copy = (table: string, columns: string, rows: Row[]) =>
        db.query(`INSERT INTO "${table}" (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::"${table}", $1::jsonb)`, [JSON.stringify(rows)]);
      await copy("Chat", `id, "userId", title, "createdAt", "updatedAt"`, chats);
      await copy("Message", `id, "chatId", "userId", role, content, attachments, "createdAt"`, messages);
      return db.query(sql, params);
    },
    user: {
      findUnique: async ({ where }: Row) => users.get(where.id) ?? null,
      findUniqueOrThrow: async ({ where }: Row) => {
        if (!users.has(where.id)) throw failure("P2025");
        return users.get(where.id)!;
      },
      create: async ({ data }: Row) => {
        const row = { createdAt: now(), ...data };
        users.set(data.id, row);
        return row;
      },
      createMany: async ({ data, skipDuplicates }: Row) => {
        for (const row of data) {
          const taken = [...users.values()].some((user) => user.id === row.id || user.email === row.email);
          if (taken && !skipDuplicates) throw failure("P2002");
          if (!taken) users.set(row.id, { createdAt: now(), ...row });
        }
      },
      upsert: async ({ where, update, create }: Row) => {
        const existing = users.get(where.id);
        const row = existing ? { ...existing, ...update } : { createdAt: now(), ...create };
        users.set(where.id, row);
        return row;
      },
      update: async ({ where, data }: Row) => {
        if (!users.has(where.id)) throw failure("P2025");
        const row = { ...users.get(where.id)!, ...data };
        users.set(where.id, row);
        return row;
      },
      deleteMany: async ({ where }: Row) => {
        removeChats((c) => c.userId === where.id);
        removeWhere(messages, (m) => m.userId === where.id);
        users.delete(where.id);
      },
    },
    chat: {
      findMany: async ({ where, orderBy }: Row) => {
        const rows = chats.filter((c) => c.userId === where.userId);
        if (orderBy?.updatedAt === "desc") rows.sort((a, b) => b.updatedAt - a.updatedAt);
        return rows.map(({ id, title }) => ({ id, title }));
      },
      findUnique: async ({ where, include }: Row) => {
        const chat = findChat(where.id);
        return chat ? withMessages(chat, include) : null;
      },
      create: async ({ data, include }: Row) => {
        const { messages: nested, ...rest } = data;
        const chat = { id: chatSeq++, title: null, context: null, createdAt: now(), updatedAt: now(), ...rest };
        chats.push(chat);
        for (const message of nested?.create ?? []) {
          messages.push({ id: messageSeq++, chatId: chat.id, createdAt: now(), ...message });
        }
        return withMessages(chat, include);
      },
      update: async ({ where, data }: Row) => {
        const chat = findChat(where.id)!;
        Object.assign(chat, data, { updatedAt: now() });
        return { ...chat };
      },
      delete: async ({ where }: Row) => {
        removeChats((c) => c.id === where.id);
      },
    },
    message: {
      create: async ({ data }: Row) => {
        const row = { id: messageSeq++, createdAt: now(), ...data };
        messages.push(row);
        return row;
      },
      findMany: async ({ where, orderBy }: Row) => {
        const rows = messages.filter((m) => m.chatId === where.chatId);
        if (orderBy?.createdAt === "asc") rows.sort((a, b) => a.createdAt - b.createdAt);
        return rows;
      },
    },
  };

  const reset = () => {
    users.clear();
    chats.length = 0;
    messages.length = 0;
  };

  /** A person with one chat holding their message and Luno's answer. */
  const seedPerson = async (id: string) => {
    await prisma.user.upsert({ where: { id: "luno-ai" }, update: {}, create: { id: "luno-ai", email: "luno-ai@local" } });
    await prisma.user.create({ data: { id, email: `${id}@example.com` } });
    const chat = await prisma.chat.create({ data: { userId: id, title: `${id}'s chat`, messages: { create: [{ content: "Hi", userId: id, role: "user" }] } } });
    await prisma.message.create({ data: { chatId: chat.id, userId: "luno-ai", content: "Hello", role: "assistant" } });
  };

  return { prisma, users, chats, messages, reset, seedPerson };
}
