import { cutText } from "@/lib/cutText";

/** Most that is kept of a result: characters, pictures, and bytes of all pictures together. */
export const PYTHON_LIMITS = { text: 20_000, error: 4_000, images: 4, imageBytes: 500_000 };
const LOAD_MS = 90_000;
const RUN_MS = 20_000;
const MAX_PIXELS = 16_000_000; // a small file can unpack to a picture that fills the memory

export type PythonResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** PNG files. */
  images: Uint8Array<ArrayBuffer>[];
  error?: string;
  /** How long the code ran, without loading. */
  seconds: number;
};

function isPng(image: unknown): image is Uint8Array<ArrayBuffer> {
  if (Object.prototype.toString.call(image) !== "[object Uint8Array]") return false;
  const { buffer, byteOffset, byteLength } = image as Uint8Array<ArrayBuffer>;
  if (byteLength < 24) return false;
  const view = new DataView(buffer, byteOffset);
  const pixels = view.getUint32(16) * view.getUint32(20);
  return view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && pixels > 0 && pixels <= MAX_PIXELS;
}

/** Without what the database cannot store: null characters, and halves of surrogate pairs become "\ufffd". */
const clean = (text: string) => text.toWellFormed().replaceAll("\0", "");

/** The result in a message, cut to size, or null when it does not have the right shape. */
export function readResult({ ok, stdout, stderr, images, error }: Record<string, unknown>): Omit<PythonResult, "seconds"> | null {
  if (typeof ok !== "boolean" || typeof stdout !== "string" || typeof stderr !== "string" || !Array.isArray(images)) return null;
  if (error !== undefined && typeof error !== "string") return null;
  let left = PYTHON_LIMITS.imageBytes;
  return {
    ok,
    stdout: cutText(clean(stdout), PYTHON_LIMITS.text),
    stderr: cutText(clean(stderr), PYTHON_LIMITS.text),
    images: images.filter((image) => isPng(image) && image.byteLength <= left && (left -= image.byteLength, true)).slice(0, PYTHON_LIMITS.images),
    ...(error !== undefined && { error: clean(error.slice(-PYTHON_LIMITS.error)) }), // the end names the mistake
  };
}

/**
 * Runs Python in a frame of its own (public/python-sandbox.html) that has no access to the app, and removes the frame
 * afterwards. Failures of the code are in the result; the promise only rejects, with the signal's reason, when cancelled.
 * The result is whatever the code says it is: show it as text, never as markup.
 */
export function runPython(code: string, { signal, onProgress }: { signal?: AbortSignal; onProgress?: (text: string) => void } = {}): Promise<PythonResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const token = crypto.randomUUID();
    const frame = document.createElement("iframe");
    let startedAt: number | undefined;

    const close = () => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
      frame.remove(); // ends the worker too, also in the middle of an endless loop
    };
    const finish = (result: Omit<PythonResult, "seconds">) => {
      close();
      resolve({ ...result, seconds: startedAt === undefined ? 0 : Math.round((Date.now() - startedAt) / 100) / 10 });
    };
    const fail = (error: string) => finish({ ok: false, stdout: "", stderr: "", images: [], error });
    const notLoaded = () => fail("Python could not be loaded, so the code did not run.");
    const onAbort = () => {
      close();
      reject(signal!.reason);
    };
    const onMessage = ({ source, data }: MessageEvent) => {
      if (!source || source !== frame.contentWindow || data?.token !== token) return;
      if (startedAt !== undefined) {
        const result = data.type === "result" && readResult(data);
        if (result) finish(result);
      } else if (data.type === "running") {
        startedAt = Date.now();
        clearTimeout(timer);
        timer = setTimeout(() => fail(`Stopped: the code ran for more than ${RUN_MS / 1000} seconds.`), RUN_MS);
        onProgress?.("Running");
      } else if (data.type === "progress" && typeof data.text === "string") {
        onProgress?.(cutText(data.text, 200));
      } else if (data.type === "failed") notLoaded();
    };

    let timer = setTimeout(notLoaded, LOAD_MS);
    window.addEventListener("message", onMessage);
    signal?.addEventListener("abort", onAbort);
    frame.setAttribute("sandbox", "allow-scripts");
    frame.hidden = true;
    frame.src = "/python-sandbox.html";
    // The frame has no origin, so "*" is the only address that reaches it.
    frame.addEventListener("load", () => frame.contentWindow?.postMessage({ token, code, limits: PYTHON_LIMITS }, "*"), { once: true });
    document.body.append(frame);
  });
}
