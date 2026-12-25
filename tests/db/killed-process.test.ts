import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@/generated/prisma";
import { loadRun } from "@/lib/engine/store";
import { textOf } from "@/lib/engine/transcript";
import type { Db, RunEvent } from "@/lib/engine/types";
import { accepted, addPerson } from "../helpers/engine";
import { sseEvent } from "../helpers/gemini";
import { withMigratedDatabase } from "../helpers/testDatabase";

const ANSWER = Array.from({ length: 60 }, (_, i) => `Fact ${i} is about thing ${i * 7} 🎉.`).join(" ");

/** A Gemini on this machine that writes ANSWER over about 3 seconds, from where the text it is given stops. Its pieces may cut an emoji in two. */
async function startModel() {
  const starts: number[] = [];
  const server = createServer(async (req, res) => {
    const body = JSON.parse(Buffer.concat(await req.toArray()).toString());
    const soFar = body.contents.filter((c: any) => c.role === "model").at(-1)?.parts[0].text ?? "";
    assert.ok(ANSWER.startsWith(soFar), "the model is given the text exactly as it was saved");
    starts.push(soFar.length);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let at = soFar.length; at < ANSWER.length && !res.destroyed; at += 40) {
      res.write(sseEvent([{ text: ANSWER.slice(at, at + 40) }], at + 40 >= ANSWER.length ? "STOP" : undefined));
      await delay(60);
    }
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, starts, stop: () => { server.close(); server.closeAllConnections(); } };
}

test("a process killed in the middle of an answer is replaced by another one, and nothing is lost or repeated", () =>
  withMigratedDatabase(async (url) => {
    const client = new PrismaClient({ datasourceUrl: url.href });
    const db: Db = { query: (sql, params = []) => client.$queryRawUnsafe(sql, ...params) };
    const model = await startModel();
    const log = (runId: string) => db.query<RunEvent>(`SELECT seq, type, data FROM "RunEvent" WHERE "runId" = $1 ORDER BY seq`, [runId]);
    /** One process, without a shell or a launcher between it and the signal. */
    const start = (runId: string) =>
      spawn(process.execPath, ["--import", "tsx", "tests/helpers/runWorker.ts", runId], {
        env: { ...process.env, DATABASE_URL: url.href, MODEL_URL: model.url, BOT_API: "made-up", GROQ_API_KEY: "", OPENROUTER_API_KEY: "", GEMINI_HEDGE_MS: "60000" },
        stdio: ["ignore", "ignore", "inherit"],
      });
    const processes: ReturnType<typeof start>[] = [];
    try {
      await addPerson(db, "ann");
      const { id } = await accepted(db, { content: "Tell me some facts" });

      const first = start(id);
      processes.push(first);
      while (textOf(await log(id)).length < 400) {
        assert.equal(first.exitCode, null, "the first process is still at work");
        await delay(50);
      }
      first.kill("SIGKILL");
      assert.deepEqual(await once(first, "exit"), [null, "SIGKILL"]);
      const before = await log(id);
      const saved = textOf(before);
      assert.ok(saved.length < ANSWER.length);
      assert.equal((await loadRun(db, id))!.status, "running", "it had no chance to hand over");

      const second = start(id);
      processes.push(second);
      assert.deepEqual(await once(second, "exit"), [0, null]);

      const after = await log(id);
      const messages = await db.query<{ content: string }>(`SELECT content FROM "Message" WHERE "runId" = $1`, [id]);
      const run = (await loadRun(db, id))!;
      assert.deepEqual([run.status, run.epoch, run.takeovers], ["done", 2, 1]);
      assert.deepEqual(after.slice(0, before.length), before, "what was saved is not changed");
      assert.deepEqual(after.map((e) => e.seq), after.map((_, i) => i + 1));
      assert.equal(after.filter((e) => e.type === "takeover").length, 1);
      assert.equal(after.at(-1)!.type, "end");
      assert.equal(textOf(after), ANSWER);
      assert.deepEqual(messages.map((m) => m.content), [ANSWER]);
      assert.deepEqual(model.starts, [0, saved.length], "the second process went on from the last saved character");
    } finally {
      for (const child of processes) child.kill("SIGKILL");
      model.stop();
      await client.$disconnect();
    }
  }));
