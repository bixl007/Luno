import { clerkClient } from "@clerk/nextjs/server";
import type { User } from "@/generated/prisma";
import { errorSummary } from "@/lib/errorSummary";
import prisma from "./prisma";

const LOOKUP_TIMEOUT_MS = 5000;

/** The person's row, created first if it is missing and Clerk has the account. Otherwise the reason and HTTP status to answer with. */
export async function ensureUser(
  id: string,
  details: { email: string; username?: string | null } = { email: `${id}@noemail.local` }
): Promise<{ user: User } | { error: string; status: 401 | 503 }> {
  const existing = await prisma.user.findUnique({ where: { id } });
  if (existing) return { user: existing };

  let timer: NodeJS.Timeout | undefined;
  try {
    const { users } = await clerkClient();
    const tooSlow = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("No answer"), { code: "ETIMEDOUT" })), LOOKUP_TIMEOUT_MS);
    });
    await Promise.race([users.getUser(id), tooSlow]);
  } catch (error: any) {
    if (error?.status === 404) return { error: "Unauthorized", status: 401 };
    console.error("Looking up the Clerk account failed:", errorSummary(error));
    return { error: "Your account couldn't be checked. Please try again.", status: 503 };
  } finally {
    clearTimeout(timer);
  }
  // Two first requests can arrive together: the second insert is skipped and both read the same row.
  await prisma.user.createMany({ data: [{ id, ...details }], skipDuplicates: true });
  return { user: await prisma.user.findUniqueOrThrow({ where: { id } }) };
}
