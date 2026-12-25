// The systems, each described in the few ways a person or a host touches it. Nothing here looks inside one.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Message } from "./judge";
import { buildLuno, migrateLuno } from "./luno/build";

/** What one open browser tab shows and what can be done in it. */
export type Page = {
  readonly messages: Message[];
  /** A reply is being written, as far as the tab knows. */
  readonly busy: boolean;
  readonly error: string | null;
  /** The chat that is open; loading the tab again opens the same one. */
  readonly chatId: number | string | null;
  newChat(): Promise<unknown>;
  open(chatId: any): Promise<unknown>;
  send(text: string): Promise<unknown>;
  /** Left out by a system that has no Stop button. */
  stop?(): Promise<unknown>;
};
/** A page module's default export. It calls `onChange` whenever the page shows something else. */
export type OpenPage = (options: { baseUrl: string; onChange: () => void; source: string }) => Promise<Page>;

export type System = {
  name: string;
  /** Exactly which code is measured, for the result file. */
  version: string;
  /** Makes an empty database ready, once; every round starts with a copy of it. */
  prepare?(databaseUrl: string): void;
  /** How to start one server. It gets PORT, DATABASE_URL and MODEL_URL as environment variables. */
  server: { args: string[]; cwd: string; env?: Record<string, string> };
  /** The module that opens a page, and what it needs to find the system's own client code. */
  page: { module: string; source: string };
};

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const git = (...args: string[]) => execFileSync("git", args, { cwd: here("."), encoding: "utf8" }).trim();

/** A chatbot in the form of ../start: `node server.ts`, and a ChatClient in public/chat.js. */
function chatbot(name: string, folder: string): System {
  const cwd = here(`../${folder}`);
  if (!existsSync(`${cwd}/node_modules`)) throw new Error(`Run npm ci in ${cwd} first`);
  if (git("status", "--porcelain", "--", cwd)) throw new Error(`${cwd} has changes that are not committed`);
  return { name, version: `challenge/${folder} ${git("rev-parse", `HEAD:challenge/${folder}`)}`, server: { args: ["server.ts"], cwd }, page: { module: here("chatClientPage.ts"), source: `${cwd}/public/chat.js` } };
}

export const systems: Record<string, () => System> = {
  ordinary: () => chatbot("ordinary", "start"),
  rival: () => chatbot("rival", "rival"),
  luno: () => {
    const { folder, commit } = buildLuno(process.env.LUNO_REF ?? "HEAD");
    return {
      name: "luno",
      version: `commit ${commit}`,
      prepare: (databaseUrl) => migrateLuno(folder, databaseUrl),
      server: {
        args: ["--import", here("luno/onlyThisMachine.mjs"), `${folder}/node_modules/next/dist/bin/next`, "start", "-H", "127.0.0.1"],
        cwd: folder,
        env: { NODE_ENV: "production", GROQ_API_KEY: "made-up", BOT_API: "made-up", NEXT_TELEMETRY_DISABLED: "1" },
      },
      page: { module: here("luno/page.ts"), source: `${folder}/client.mjs` },
    };
  },
};
