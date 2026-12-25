// Gives messages from before runs their place in the conversation and their sources. Without --yes it only counts.
// Prints counts and the database host's name, nothing else. See okf/operations/go-live.md.
import type { Prisma } from "@/generated/prisma";
import { moveOldMessages, type Database } from "@/lib/db/moveOldMessages";
import prisma from "@/lib/db/prisma";
import type { Db } from "@/lib/engine/types";
import { errorSummary } from "@/lib/errorSummary";

const through = (on: Prisma.TransactionClient): Db => ({ query: (sql, params = []) => on.$queryRawUnsafe(sql, ...params) });
const db: Database = {
  ...through(prisma),
  // Long enough to wait for a reply that is being saved over a slow connection.
  transaction: (run) => prisma.$transaction((tx) => run(through(tx)), { maxWait: 30_000, timeout: 60_000 }),
};

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const write = args.includes("--yes");
  if (args.some((arg) => arg !== "--yes")) {
    console.log("The only option is --yes. Nothing was read or changed.");
    return 1;
  }
  // Not `new URL`: its error holds the whole address, password included.
  const url = URL.parse(process.env.DATABASE_URL ?? "");
  if (!url) {
    console.log("DATABASE_URL is missing or is not an address. Nothing was read or changed.");
    return 1;
  }
  console.log(`Database host: ${url.searchParams.get("host") ?? url.hostname}`);
  console.log(write ? "Moving old messages." : "Counting only, nothing will be changed.");
  try {
    const moved = await moveOldMessages(db, write, (done, of) => {
      if (done % 100 === 0 || done === of) console.log(`${done} of ${of} chats looked at`);
    });
    console.log(`Chats ${write ? "changed" : "to change"}: ${moved.chats}`);
    console.log(`Messages ${write ? "linked" : "to link"} to the one before them: ${moved.linked}`);
    console.log(`Old messages without a place on the branch on screen: ${moved.beside}`);
    console.log(`Source lists ${write ? "moved" : "to move"} out of the text: ${moved.sources}`);
    console.log(`Answers left as they are, because their list is not the app's own: ${moved.unread}`);
    console.log(`Chats left for the next time, because a reply is being made or messages are being deleted: ${moved.busy}`);
    console.log(write ? "Done. It can be run again at any time." : "Nothing was changed. To move them: npm run move-messages -- --yes");
    return 0;
  } catch (error) {
    console.log(`Stopped: ${errorSummary(error)}. ${write ? "Chats that were done stay done and the others are unchanged. Run it again." : "Nothing was changed."}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().then((code) => {
  process.exitCode = code;
});
