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
  const findChat = (id: number) => chats.find((c) => c.id === id);
  const removeWhere = (rows: Row[], matches: (row: Row) => boolean) => {
    for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i])) rows.splice(i, 1);
  };
  /** The database refuses to delete a row that others still point to. */
  const refuseIf = (inUse: boolean) => {
    if (inUse) throw Object.assign(new Error("Foreign key constraint violated"), { name: "PrismaClientKnownRequestError", code: "P2003" });
  };

  const prisma = {
    $transaction: async (operations: Promise<unknown>[]) => Promise.all(operations),
    user: {
      findUnique: async ({ where }: Row) => users.get(where.id) ?? null,
      findUniqueOrThrow: async ({ where }: Row) => {
        if (!users.has(where.id)) throw Object.assign(new Error("Not found"), { name: "PrismaClientKnownRequestError", code: "P2025" });
        return users.get(where.id)!;
      },
      create: async ({ data }: Row) => {
        const row = { createdAt: now(), ...data };
        users.set(data.id, row);
        return row;
      },
      /** As with `skipDuplicates`: a row whose id or email is taken is left out. */
      createMany: async ({ data }: Row) => {
        for (const row of data) {
          if (![...users.values()].some((user) => user.id === row.id || user.email === row.email)) users.set(row.id, { createdAt: now(), ...row });
        }
      },
      upsert: async ({ where, update, create }: Row) => {
        const existing = users.get(where.id);
        const row = existing ? { ...existing, ...update } : { createdAt: now(), ...create };
        users.set(where.id, row);
        return row;
      },
      update: async ({ where, data }: Row) => {
        const row = { ...users.get(where.id)!, ...data };
        users.set(where.id, row);
        return row;
      },
      deleteMany: async ({ where }: Row) => {
        refuseIf(users.has(where.id) && [...chats, ...messages].some((row) => row.userId === where.id));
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
        chats.splice(chats.findIndex((c) => c.id === where.id), 1);
      },
      deleteMany: async ({ where }: Row) => {
        refuseIf(messages.some((m) => findChat(m.chatId)?.userId === where.userId));
        removeWhere(chats, (c) => c.userId === where.userId);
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
      deleteMany: async ({ where }: Row) => {
        const matches = (m: Row, w: Row): boolean =>
          w.OR ? w.OR.some((part: Row) => matches(m, part)) : w.chat ? findChat(m.chatId)?.userId === w.chat.userId : w.userId ? m.userId === w.userId : m.chatId === w.chatId;
        removeWhere(messages, (m) => matches(m, where));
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
