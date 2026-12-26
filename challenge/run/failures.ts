// What goes wrong, the same for every system. A failure touches processes, connections and tabs only.
import { setTimeout as delay } from "node:timers/promises";
import type { Door } from "./door";

/** How long a frozen server sleeps. Longer than a server is usually given before another one takes over its work. */
export const FREEZE_MS = 45_000;
/** How long the load balancer waits for a frozen server before it ends its connections and uses the other one. */
const UNHEALTHY_MS = 3000;
const RESTART_MS = 1000;
const OFFLINE_MS = 1000;
const RELOAD_MS = 300;

export type Server = { port: number; kill(): void; freeze(): void; wake(): void; restart(): Promise<void> };
export type Person = {
  door: Door;
  /** The words that only this person's question has. */
  topic: string;
  /** From 0 to 1, always the same for the same seed. */
  random: number;
  reload(afterMs: number): Promise<void>;
  stop(): Promise<unknown>;
};
export type Scene = { servers: Server[]; people: Person[] };

export type Failure = {
  what: string;
  /** Which of the three prompts names it. */
  prompt: 1 | 2 | null;
  servers: 1 | 2;
  /** Before the questions are sent. */
  prepare?(scene: Scene): void;
  /** While the replies are being written. It resolves when nothing more will be done. */
  strike?(scene: Scene): Promise<unknown>;
  /** Only for systems with a Stop button; the reply is then meant to stay a beginning. */
  stops?: true;
};

const everyone = (scene: Scene, act: (person: Person) => Promise<unknown>) => Promise.all(scene.people.map(act));

export const failures: Record<string, Failure> = {
  none: { what: "Nothing goes wrong", prompt: null, servers: 2 },
  "crash, restarted": {
    what: "The only server is killed (SIGKILL) and starts again after 1 second",
    prompt: 1,
    servers: 1,
    async strike({ servers: [server] }) {
      server.kill();
      await delay(RESTART_MS);
      await server.restart();
    },
  },
  "crash, second server": {
    what: "One of two servers is killed (SIGKILL) and stays away; the other one gets the next requests",
    prompt: 2,
    servers: 2,
    async strike({ servers, people }) {
      servers[0].kill();
      for (const { door } of people) door.target = servers[1].port;
    },
  },
  "connection lost": {
    what: "The browser is offline for 1 second and then reaches the other server",
    prompt: 2,
    servers: 2,
    strike: (scene) =>
      everyone(scene, ({ door }) => {
        door.target = scene.servers[1].port;
        return door.cut(OFFLINE_MS);
      }),
  },
  "page refreshed": {
    what: "The tab is loaded again and reaches the other server",
    prompt: 2,
    servers: 2,
    strike: (scene) =>
      everyone(scene, ({ door, reload }) => {
        door.target = scene.servers[1].port;
        return reload(RELOAD_MS);
      }),
  },
  "server frozen": {
    what: `One of two servers stands still (SIGSTOP) for ${FREEZE_MS / 1000} seconds and then goes on (SIGCONT); after ${UNHEALTHY_MS / 1000} seconds its connections are ended and the other one gets the requests`,
    prompt: null,
    servers: 2,
    async strike({ servers, people }) {
      servers[0].freeze();
      await delay(UNHEALTHY_MS);
      for (const { door } of people) {
        door.target = servers[1].port;
        void door.cut(0);
      }
      await delay(FREEZE_MS - UNHEALTHY_MS);
      servers[0].wake();
    },
  },
  "sent twice": {
    what: "The network delivers the request with the question a second time, to the other server, up to 0.3 seconds later",
    prompt: null,
    servers: 2,
    prepare({ servers, people }) {
      for (const { door, topic, random } of people) door.repeat = { text: topic, to: servers[1].port, afterMs: random * 300 };
    },
  },
  "stop pressed": { what: "The person presses Stop", prompt: null, servers: 2, stops: true, strike: (scene) => everyone(scene, ({ stop }) => stop()) },
};
