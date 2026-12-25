import type { Db } from "@/lib/engine/types";
import prisma from "./prisma";

/** The engine's database: plain SQL with numbered parameters, through the app's Prisma client. */
export const db: Db = { query: (sql, params = []) => prisma.$queryRawUnsafe(sql, ...params) };
