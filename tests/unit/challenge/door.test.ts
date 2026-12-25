import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openDoor, type Door } from "../../../challenge/run/door";

// Two servers that say who they are and what they got; /slow never ends.
const seen: string[] = [];
const servers = ["a", "b"].map((name) =>
  createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray()).toString();
    seen.push(`${name} ${req.method} ${req.headers["x-person"]} ${body}`);
    res.write(name);
    if (req.url !== "/slow") res.end();
  }),
);
const portOf = (i: number) => (servers[i].address() as AddressInfo).port;
let door: Door;
before(async () => {
  for (const server of servers) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  door = await openDoor("ann");
  door.target = portOf(0);
});
after(() => {
  door.close();
  for (const server of servers) server.closeAllConnections(), server.close();
});
const text = async (path = "/", init?: RequestInit) => (await fetch(door.url + path, init)).text();

test("requests go to the chosen server, with the person's name", async () => {
  assert.equal(await text(), "a");
  door.target = portOf(1);
  assert.equal(await text(), "b");
  door.target = portOf(0);
  assert.deepEqual(seen.splice(0), ["a GET ann ", "b GET ann "]);
});

test("cutting ends what is open, and nothing gets through until it is over", async () => {
  const reader = (await fetch(`${door.url}/slow`)).body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "a");
  const over = door.cut(150);
  await assert.rejects(reader.read());
  await assert.rejects(text());
  await over;
  assert.equal(await text(), "a");
  seen.length = 0;
});

test("a server that cannot be reached looks like a lost connection", async () => {
  door.target = 1;
  await assert.rejects(text());
  door.target = portOf(0);
});

test("the send with the given text is delivered a second time, to the other server", async () => {
  door.repeat = { text: "case K7Q2", to: portOf(1), afterMs: 20 };
  assert.equal(await text("/other", { method: "POST", body: "{}" }), "a");
  assert.equal(await text("/send", { method: "POST", body: "about case K7Q2" }), "a");
  await delay(150);
  assert.deepEqual(seen.splice(0), ["a POST ann {}", "a POST ann about case K7Q2", "b POST ann about case K7Q2"]);
});
