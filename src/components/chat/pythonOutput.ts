import { readResult } from "@/lib/python/runPython";
import type { PythonOutput } from "./types";

export function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null; // not base64, so not a picture either
  }
}

/** Saved output after the checks that output fresh from the sandbox goes through, or undefined when it has another shape. */
export function checkSaved({ stdout, stderr, images, error }: PythonOutput): PythonOutput | undefined {
  const checked = readResult({ ok: true, stdout, stderr, error, images: images.map(fromBase64) });
  return checked ? { stdout: checked.stdout, stderr: checked.stderr, images: checked.images.map(toBase64), error: checked.error } : undefined;
}
