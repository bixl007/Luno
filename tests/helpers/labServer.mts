// A process of its own that works on the Lab runs it is given until they have ended, as a server that shows them does.
import { setTimeout as wait } from "node:timers/promises";
import { db } from "@/lib/db/sql";
import { loadRun } from "@/lib/engine/store";
import { workOnLabRun } from "@/lib/lab/worker";

await Promise.all(
  process.argv.slice(2).map(async (id) => {
    while ((await loadRun(db, id))!.status !== "done") {
      await workOnLabRun(id, Date.now());
      await wait(250);
    }
  }),
);
process.exit();
