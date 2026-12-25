import type { Prisma, PrismaClient } from "@/generated/prisma";
import type { Db } from "@/lib/engine/types";
import prisma from "./prisma";

/** Plain SQL with numbered parameters through a Prisma client. */
export const queriesOf = (client: PrismaClient): Db => ({
  query: async <T>(sql: string, params: unknown[] = []) => {
    try {
      return await client.$queryRawUnsafe<T[]>(sql, ...params);
    } catch (error) {
      // The server closed the connection. Prisma would use it again for up to 15 seconds; this makes it open new ones
      // for the next query, and lets the queries that still run finish.
      if ((error as Prisma.PrismaClientKnownRequestError).code === "P1017") await client.$disconnect();
      throw error;
    }
  },
});

/** The engine's database, through the app's Prisma client. */
export const db = queriesOf(prisma);
