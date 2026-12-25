// One person's way to the servers: the network and the load balancer in one. It knows nothing about the systems.
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export type Door = Awaited<ReturnType<typeof openDoor>>;

export async function openDoor(person: string) {
  let offline = false;

  function forward(port: number, req: IncomingMessage, body: Buffer, res?: ServerResponse) {
    const headers = { ...req.headers, "x-person": person }; // who is signed in, for a system that has people
    const up = request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers, agent: false }, (answer) => {
      if (!res) return void answer.resume().on("error", () => {});
      res.writeHead(answer.statusCode!, answer.headers);
      res.flushHeaders();
      answer.on("error", () => res.destroy());
      answer.pipe(res);
    });
    up.on("error", () => res?.destroy());
    res?.on("close", () => up.destroy());
    up.end(body);
  }

  const server = createServer(async (req, res) => {
    try {
      const body = Buffer.concat(await req.toArray());
      const { repeat } = door;
      if (repeat && req.method === "POST" && body.includes(repeat.text)) {
        door.repeat = undefined;
        setTimeout(() => forward(repeat.to, req, body), repeat.afterMs);
      }
      forward(door.target, req, body, res);
    } catch {
      res.destroy(); // the person left while sending
    }
  });
  server.on("connection", (socket) => offline && socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const door = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** The port of the server that gets new requests. */
    target: 0,
    /** Delivers the next POST that has `text` in it once more, to another server, as a network that tries again does. */
    repeat: undefined as { text: string; to: number; afterMs: number } | undefined,
    /** Ends every open connection and lets no new one through for `ms`. */
    async cut(ms: number) {
      offline = true;
      server.closeAllConnections();
      await delay(ms);
      offline = false;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
  return door;
}
