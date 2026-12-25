import prisma from "./prisma";

/** Deletes a person's row; the database deletes everything they own with it. A person with no data is not an error. */
export async function deleteUserData(userId: string): Promise<void> {
  // Its messages are the answers in every chat, and they would go too.
  if (userId === "luno-ai") throw new Error("The assistant user is shared by every chat");
  await prisma.user.deleteMany({ where: { id: userId } });
}
