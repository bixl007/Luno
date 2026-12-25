"use client";

import { useEffect, useState } from "react";
import type { Activity } from "@/lib/http/runFollower";
import type { PythonOutput } from "./types";

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Runs the Python a reply waits for in this browser and sends the result back. Leaving the chat cancels it; coming back
 * starts it again as long as the reply still waits. Returns the results by the key of their activity.
 */
export function usePython(runId: string | null, activity: Activity[], send: (url: string, init: RequestInit) => Promise<Response>): Record<string, PythonOutput> {
  const [results, setResults] = useState<Record<string, PythonOutput>>({});
  const { step, code, key } = activity.find((a) => a.state === "waiting" && a.code) ?? {};

  useEffect(() => setResults({}), [runId]);

  useEffect(() => {
    if (!runId || !code || !key) return;
    const left = new AbortController();
    (async () => {
      const { runPython } = await import("@/lib/python/runPython");
      const { ok, stdout, stderr, error, images: pictures } = await runPython(code, { signal: left.signal });
      const images = pictures.map(toBase64);
      setResults((prev) => ({ ...prev, [key]: { stdout, stderr, images, error } }));
      const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ok, stdout, stderr, images, error }) };
      for (let tries = 0; tries < 3 && !left.signal.aborted; tries++) {
        const res = await send(`/api/runs/${runId}/steps/${step}`, init).catch(() => null);
        if (res && res.status < 500) return;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })().catch(() => {}); // cancelled; without a result the reply goes on by itself after its wait
    return () => left.abort();
  }, [runId, step, code, key, send]);

  return results;
}
