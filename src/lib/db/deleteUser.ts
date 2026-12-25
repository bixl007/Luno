import prisma from "./prisma";

/** Deletes a person's chats, every message in them, and their user row. A person with no data is not an error. */
export async function deleteUserData(userId: string): Promise<void> {
  if (userId === "luno-ai") throw new Error("The assistant user is shared by every chat");
  // Messages go first and by chat too: Luno's answers belong to the shared assistant user.
  await prisma.$transaction([
    prisma.message.deleteMany({ where: { OR: [{ userId }, { chat: { userId } }] } }),
    prisma.chat.deleteMany({ where: { userId } }),
    prisma.user.deleteMany({ where: { id: userId } }),
  ]);
}
