import type { Db } from "@/lib/engine/types";
import prisma from "./prisma";

/**
 * The engine's database: plain SQL with numbered parameters, through the app's Prisma client. `async`, because Prisma
 * starts a query only when something waits for it, and a caller may not.
 */
export const db: Db = { query: async (sql, params = []) => prisma.$queryRawUnsafe(sql, ...params) };
