import type { Db } from "@/lib/engine/types";
import prisma, { replaceClient } from "./prisma";

const CONNECTION_CLOSED = "P1017";

/** The engine's database: plain SQL with numbered parameters, through the app's Prisma client. */
export const db: Db = {
  query: async <T>(sql: string, params: unknown[] = []) => {
    const client = prisma;
    try {
      return await client.$queryRawUnsafe<T[]>(sql, ...params);
    } catch (error) {
      if (Object(error).code === CONNECTION_CLOSED) replaceClient(client);
      throw error;
    }
  },
};
