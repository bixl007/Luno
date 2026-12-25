import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { textOf } from "@/lib/engine/transcript";
import type { RunEvent } from "@/lib/engine/types";
import { STAND_IN_ANSWERS } from "@/lib/lab/questions";
import { withMigratedDatabase } from "../helpers/testDatabase";

// Two real processes and a real Postgres, in real time: about 35 seconds.
test("a visitor's crash ends the process that writes, and another process finishes every answer it was writing", () =>
  withMigratedDatabase(async (url) => {
    Object.assign(process.env, { DATABASE_URL: url.href, LAB_SECRET: "a-test-secret-of-at-least-32-characters", LAB_CRASH: "exit" }); // read by what is loaded next
    for (const key of ["BOT_API", "GROQ_API_KEY", "OPENROUTER_API_KEY"]) delete process.env[key];
    const { default: client } = await import("@/lib/db/prisma");
    const { db } = await import("@/lib/db/sql");
    const { askForCrash, recording, startRun } = await import("@/lib/lab/runs");
    const servers: ReturnType<typeof spawn>[] = [];
    const server = (...ids: string[]) => {
      const started = spawn(process.execPath, ["--import", "tsx", "tests/helpers/labServer.mts", ...ids], { stdio: ["ignore", "ignore", "inherit"] });
      servers.push(started);
      return { ended: once(started, "exit") as Promise<[number | null, string | null]> };
    };
    const seq = async (id: string) => (await db.query<{ seq: number }>(`SELECT seq FROM "Run" WHERE id = $1`, [id]))[0].seq;
    try {
      const { id } = (await startRun("ann", 0))!;
      const { id: other } = (await startRun("bob", 1))!;
      const first = server(id, other);
      while ((await seq(id)) < 10 || (await seq(other)) < 10) await wait(100);
      const second = server(id, other);
      await wait(1000);
      await askForCrash(id, "ann");
      assert.deepEqual(await first.ended, [1, null], "it ended itself");
      assert.deepEqual(await second.ended, [0, null]);

      const [saved] = await db.query<{ content: string; takeovers: number; workers: Record<string, string> }>(
        `SELECT m.content, r.takeovers, l.workers FROM "Run" r JOIN "Message" m ON m."runId" = r.id JOIN "LabRun" l ON l."runId" = r.id WHERE r.id = $1`,
        [id],
      );
      assert.deepEqual([saved.content, saved.takeovers], [STAND_IN_ANSWERS[0], 1]);
      assert.equal(new Set(Object.values(saved.workers)).size, 2);
      const { run, events } = (await recording(0))!;
      assert.equal(textOf(events as RunEvent[]), saved.content);
      assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
      assert.ok(events.every((e) => (Date.parse(e.at) < Date.parse(run.crashedAt!)) === (e.epoch === 1)));

      const [bystander] = await db.query(
        `SELECT m.content, r.takeovers, l.workers, l."crashedAt" FROM "Run" r JOIN "Message" m ON m."runId" = r.id JOIN "LabRun" l ON l."runId" = r.id WHERE r.id = $1`,
        [other],
      );
      assert.deepEqual(bystander, { content: STAND_IN_ANSWERS[1], takeovers: 1, workers: saved.workers, crashedAt: null }, "bob's answer stopped with the process and was finished too");
    } finally {
      servers.forEach((started) => started.kill());
      await client.$disconnect();
    }
  }));
