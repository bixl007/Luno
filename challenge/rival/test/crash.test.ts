import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { after, afterEach, before, test } from "node:test";
import pg from "pg";
import { ChatClient } from "../public/chat.js";

// Kills real servers. They get a schema of their own, because a server takes over every reply that was cut off.

const schema = `crash_test_${process.pid}`;
const databaseUrl = new URL(process.env.DATABASE_URL!);
databaseUrl.searchParams.set("options", `-c search_path=${schema}`);
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The model: each call waits here until the test answers it. */
const calls: { messages: unknown; res: ServerResponse }[] = [];
const model = createServer(async (req, res) => {
  const { messages } = JSON.parse(Buffer.concat(await req.toArray()).toString());
  calls.push({ messages, res: res.writeHead(200) });
  res.flushHeaders();
});
const say = (call: number, content: string) =>
  calls[call].res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
const finish = (call: number) => calls[call].res.end("data: [DONE]\n\n");

async function until(what: string, check: () => unknown) {
  for (let i = 0; i < 1500; i++) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail(`Waited too long: ${what}`);
}

type Server = Awaited<ReturnType<typeof start>>;
const servers = new Set<Server>();
async function start(port = 0) {
  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl.href,
    PORT: String(port),
    MODEL_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`,
  };
  const child = spawn(process.execPath, ["server.ts"], { cwd: `${import.meta.dirname}/..`, env, stdio: ["ignore", "pipe", "ignore"] });
  const [line] = await Promise.race([once(child.stdout, "data"), once(child, "exit")]);
  const baseUrl = String(line).match(/http:\S+/)![0];
  const server = { child, baseUrl, port: Number(new URL(baseUrl).port) };
  servers.add(server);
  return server;
}
async function crash(server: Server) {
  servers.delete(server);
  server.child.kill("SIGKILL");
  await once(server.child, "exit");
}

/** The network between a client and a server. What it breaks are the connections of that moment, later ones work. */
async function network(server: Server) {
  const connections = new Set<{ client: Socket; silent: boolean }>();
  const net = {
    baseUrl: "",
    noAnswers: false,
    drop: () => connections.forEach(({ client }) => client.destroy()),
    silence: () => connections.forEach((connection) => (connection.silent = true)),
  };
  const proxy = createTcpServer((client) => {
    const connection = { client, silent: false };
    connections.add(connection);
    const upstream = connect(server.port, "127.0.0.1").on("error", () => {});
    client.on("error", () => {}).on("data", (data) => upstream.write(data)).on("close", () => upstream.destroy());
    upstream.on("close", () => connection.silent || client.destroy()).on("data", (data) => {
      if (net.noAnswers) client.destroy();
      else if (!connection.silent) client.write(data);
    });
  }).listen(0, "127.0.0.1");
  await once(proxy, "listening");
  proxy.unref();
  net.baseUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  return net;
}

before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await once(model.listen(0, "127.0.0.1"), "listening");
});
afterEach(async () => {
  await Promise.all([...servers].map(crash));
  await admin.query(`TRUNCATE ${schema}.chats CASCADE`);
  calls.length = 0;
});
after(async () => {
  model.closeAllConnections();
  model.close();
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
});

const shown = (client: ChatClient) => client.messages.map(({ role, content }) => [role, content]);
const last = (client: ChatClient) => client.messages.at(-1)?.content;
/** Opens the chat as a freshly loaded page and compares what it finally shows. */
async function assertSaved(baseUrl: string, chatId: number, expected: string[][]) {
  const page = new ChatClient({ baseUrl });
  await page.open(chatId);
  assert.deepEqual([shown(page), page.busy, page.error], [expected, false, null]);
}
async function ask(baseUrl: string, question = "Hello?") {
  const client = new ChatClient({ baseUrl });
  const chatId = await client.newChat();
  const call = calls.length;
  const sending = client.send(question);
  await until("the call", () => calls.length > call);
  return { client, chatId, sending };
}
const COMPLETE = [["user", "Hello?"], ["assistant", "A whole reply."]];

test("two servers can start at the same time on an empty database", async () => {
  await Promise.all([start(), start(), start()]);
});

for (const words of ["Half a ", ""]) {
  test(`a crash ${words ? "in the middle of" : "before the first word of"} a reply does not lose it`, async () => {
    const first = await start();
    const { client, chatId, sending } = await ask(first.baseUrl);
    if (words) {
      say(0, words);
      await until("the first words", () => last(client) === words);
    }
    await crash(first);
    const refreshing = new ChatClient({ baseUrl: first.baseUrl });
    const opening = refreshing.open(chatId); // while no server runs
    await sleep(700);
    const second = await start(first.port);
    await opening;
    assert.equal(refreshing.busy, true);

    await until("the second call", () => calls.length === 2);
    assert.deepEqual(calls[1].messages, [{ role: "user", content: "Hello?" }]);
    say(1, "A whole ");
    await until("the refreshed page shows the words so far", () => last(refreshing) === "A whole ");
    say(1, "reply.");
    finish(1);
    await sending;
    await until("the refreshed page is finished", () => !refreshing.busy);
    for (const page of [client, refreshing]) assert.deepEqual([shown(page), page.busy, page.error], [COMPLETE, false, null]);

    // A finished reply is not written again.
    await crash(second);
    await start(first.port);
    await sleep(6_000);
    await assertSaved(first.baseUrl, chatId, COMPLETE);
    assert.equal(calls.length, 2);
  });
}

test("a reply that is cut off again and again is given up", async () => {
  let server = await start();
  const { client, chatId, sending } = await ask(server.baseUrl);
  for (let attempt = 1; attempt <= 5; attempt++) {
    await until(`call ${attempt}`, () => calls.length === attempt);
    await crash(server);
    await admin.query(`UPDATE ${schema}.replies SET alive_at = now() - interval '1 minute'`); // instead of waiting
    server = await start(server.port);
  }
  await sending;
  assert.deepEqual([shown(client), client.busy, calls.length], [[["user", "Hello?"]], false, 5]);
  assert.match(client.error!, /try again/);
  await assertSaved(server.baseUrl, chatId, [["user", "Hello?"]]);
});

test("a reply survives when the model is not back yet after the crash", async () => {
  const server = await start();
  const { client, sending } = await ask(server.baseUrl);
  await crash(server);
  await start(server.port);
  await until("the second call", () => calls.length === 2);
  calls[1].res.destroy();
  await until("the third call", () => calls.length === 3);
  say(2, "A whole reply.");
  finish(2);
  await sending;
  assert.deepEqual([shown(client), client.error], [COMPLETE, null]);
});

test("a second server shows the reply of the first and does not write it too", async () => {
  const one = await start();
  const { client, chatId, sending } = await ask(one.baseUrl);
  say(0, "A whole ");
  const two = await start();
  await sleep(6_500); // longer than it takes to call a reply cut off
  const other = new ChatClient({ baseUrl: two.baseUrl });
  await other.open(chatId);
  assert.equal(other.busy, true);
  await until("the words so far on the second server", () => last(other) === "A whole ");
  say(0, "reply.");
  finish(0);
  await sending;
  await until("the end on the second server", () => !other.busy);
  for (const page of [client, other]) assert.deepEqual([shown(page), page.error], [COMPLETE, null]);
  assert.equal(calls.length, 1);
});

test("one of the other servers finishes the reply of a server that never comes back", async () => {
  const one = await start();
  const others = [await start(), await start()];
  const chatId = await new ChatClient({ baseUrl: one.baseUrl }).newChat();
  const body = JSON.stringify({ content: "Hello?" });
  await fetch(`${one.baseUrl}/api/chats/${chatId}/messages`, { method: "POST", body });
  const pages = others.map(({ baseUrl }) => new ChatClient({ baseUrl }));
  for (const page of pages) await page.open(chatId);
  await crash(one);
  await until("the second call", () => calls.length === 2);
  say(1, "A whole reply.");
  finish(1);
  for (const page of pages) {
    await until("the page is finished", () => !page.busy);
    assert.deepEqual([shown(page), page.error], [COMPLETE, null]);
  }
  assert.equal(calls.length, 2);
});

test("a server that was only stuck does not save a second reply", async () => {
  const stuck = await start();
  const { client, chatId, sending } = await ask(stuck.baseUrl);
  const other = await start();
  stuck.child.kill("SIGSTOP");
  await until("the second call", () => calls.length === 2);
  say(0, "Too late.");
  finish(0);
  stuck.child.kill("SIGCONT");
  await sleep(1_000);
  say(1, "A whole reply.");
  finish(1);
  await sending;
  assert.deepEqual([shown(client), client.error], [COMPLETE, null]);
  await assertSaved(other.baseUrl, chatId, COMPLETE);
});

test("a reply goes on after the connection dropped or went silent", async () => {
  const net = await network(await start());
  const { client, sending } = await ask(net.baseUrl);
  say(0, "A ");
  await until("the first word", () => last(client) === "A ");
  net.drop();
  say(0, "whole ");
  await until("the second word", () => last(client) === "A whole ");
  net.silence();
  say(0, "reply.");
  await until("the last word", () => last(client) === "A whole reply.");
  finish(0);
  await sending;
  assert.deepEqual([shown(client), client.error, calls.length], [COMPLETE, null, 1]);
});

test("no text is lost or repeated while connections keep dropping, on either server", async () => {
  const servers = [await start(), await start()];
  const nets = [await network(servers[0]), await network(servers[1])];
  const { client, chatId, sending } = await ask(nets[0].baseUrl);
  const other = new ChatClient({ baseUrl: nets[1].baseUrl });
  await other.open(chatId);

  // Emoji are cut in the middle, as model servers do, and there are characters of 1 to 4 bytes and line separators.
  const pieces = Array.from({ length: 160 }, (_, i) => [`${i} é€ `, "\u2028\n", "\ud83d", "\ude00 "][i % 4]);
  const whole = pieces.join("");
  const wrong: string[] = [];
  for (const [name, page] of Object.entries({ client, other })) {
    page.onChange = () => {
      const text = page.messages[1]?.content ?? "";
      if (!whole.startsWith(text)) wrong.push(`${name}: ${JSON.stringify(text.slice(-30))}`);
    };
  }
  for (const [i, piece] of pieces.entries()) {
    say(0, piece);
    await sleep(25 + Math.random() * 25);
    if (i % 17 === 0) nets[0].drop();
    if (i % 60 === 59) nets[1].drop();
  }
  finish(0);
  await sending;
  await until("the end on the second server", () => !other.busy);
  assert.deepEqual(wrong, []);
  for (const page of [client, other]) assert.deepEqual([last(page), page.error], [whole, null]);
  assert.equal(calls.length, 1);
});

test("a question whose answer got lost on the way is asked only once", async () => {
  const server = await start();
  const net = await network(server);
  const client = new ChatClient({ baseUrl: net.baseUrl });
  const chatId = await client.newChat();
  net.noAnswers = true;
  const sending = client.send("Hello?");
  await until("the call", () => calls.length === 1);
  await sleep(1_500); // the client has sent it again by now
  net.noAnswers = false;
  say(0, "A whole reply.");
  finish(0);
  await sending;
  assert.deepEqual([shown(client), client.error, calls.length], [COMPLETE, null, 1]);
  await assertSaved(server.baseUrl, chatId, COMPLETE);
});

test("a reply that could not be saved because the database failed is written again", async () => {
  const { client, sending } = await ask((await start()).baseUrl);
  await admin.query(`ALTER TABLE ${schema}.messages RENAME TO away`);
  say(0, "Not saved.");
  finish(0);
  await sleep(1_000);
  await admin.query(`ALTER TABLE ${schema}.away RENAME TO messages`);
  await until("the second call", () => calls.length === 2);
  say(1, "A whole reply.");
  finish(1);
  await sending;
  assert.deepEqual([shown(client), client.error], [COMPLETE, null]);
});

test("opening another chat stops showing the reply of the first", async () => {
  const { client, sending } = await ask((await start()).baseUrl);
  await client.newChat();
  say(0, "Late");
  finish(0);
  await sending;
  assert.deepEqual([shown(client), client.busy, client.error], [[], false, null]);
});
