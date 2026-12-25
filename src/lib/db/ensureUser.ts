import { clerkClient } from "@clerk/nextjs/server";
import type { User } from "@/generated/prisma";
import { errorSummary } from "@/lib/errorSummary";
import prisma from "./prisma";

/** The person's row, created first if it is missing and Clerk has the account. Otherwise the reason and HTTP status to answer with. */
export async function ensureUser(
  id: string,
  details: { email: string; username?: string | null } = { email: `${id}@noemail.local` }
): Promise<{ user: User } | { error: string; status: 401 | 503 }> {
  const existing = await prisma.user.findUnique({ where: { id } });
  if (existing) return { user: existing };

  try {
    await (await clerkClient()).users.getUser(id);
  } catch (error: any) {
    if (error?.status === 404) return { error: "Unauthorized", status: 401 };
    console.error("Looking up the Clerk account failed:", errorSummary(error));
    return { error: "Your account couldn't be checked. Please try again.", status: 503 };
  }
  // An upsert, because two first requests can arrive together.
  return { user: await prisma.user.upsert({ where: { id }, update: {}, create: { id, ...details } }) };
}
