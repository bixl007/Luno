// A browser tab: a page in a thread of its own, so that closing it ends everything it was doing, as in a browser.
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { Message } from "./judge";
import type { Page, System } from "./systems";

export type Screen = { at: number; messages: Message[]; busy: boolean; error: string | null; chatId: number | string | null; canStop: boolean };

async function insideTab({ module, source, baseUrl }: System["page"] & { baseUrl: string }) {
  let page: Page | undefined;
  const show = () => {
    if (!page) return;
    const { messages, busy, error, chatId } = page;
    parentPort!.postMessage({ at: Date.now(), messages: messages.map(({ role, content }) => ({ role, content })), busy, error, chatId, canStop: typeof page.stop === "function" });
  };
  page = (await (await import(module)).default({ baseUrl, source, onChange: show })) as Page;
  // Calls can overlap: Stop is pressed while the send still runs.
  parentPort!.on("message", async ({ id, call, args }) => {
    let failed: string | undefined;
    await Promise.resolve()
      .then(() => (page as any)[call](...args))
      .catch((error) => (failed = String(error)));
    show();
    parentPort!.postMessage({ id, failed });
  });
  show();
}
if (!isMainThread && workerData?.tab) void insideTab(workerData.tab);

export type Tab = Awaited<ReturnType<typeof openTab>>;

export async function openTab(system: System, baseUrl: string) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { tab: { ...system.page, baseUrl } } });
  /** Everything the tab has shown, in order. */
  const screens: Screen[] = [];
  const answers = new Map<number, (failed?: string) => void>();
  let calls = 0;
  let closed = false;
  worker.on("message", (message) => {
    if (message.id === undefined) return void screens.push(message);
    answers.get(message.id)?.(message.failed);
    answers.delete(message.id);
  });
  await new Promise<void>((resolve, reject) => {
    worker.once("message", () => resolve());
    worker.on("error", reject);
  });
  return {
    screens,
    get screen() {
      return screens.at(-1)!;
    },
    /** Does something in the tab. Resolves with a reason when it threw, and also when the tab is closed meanwhile. */
    do: (call: "newChat" | "open" | "send" | "stop", ...args: unknown[]) =>
      new Promise<string | undefined>((resolve) => {
        if (closed) return resolve("closed");
        answers.set(++calls, resolve);
        worker.postMessage({ id: calls, call, args });
      }),
    async close() {
      closed = true;
      for (const answer of answers.values()) answer("closed");
      await worker.terminate();
    },
  };
}
