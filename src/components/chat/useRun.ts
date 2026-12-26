"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { RunFollower, THINKING, type RunEnd, type RunView } from "@/lib/http/runFollower";

const START: RunView = { text: "", status: THINKING, activity: [] };

/** `fetch` that renews an expired sign-in once and tries again, for a laptop that has been asleep. */
export function useSignedInFetch() {
  const { getToken } = useAuth();
  const latest = useRef(getToken);
  useEffect(() => {
    latest.current = getToken;
  });
  const refreshSignIn = useCallback(
    // Offline, Clerk can keep trying for minutes.
    () => Promise.race([latest.current({ skipCache: true }), new Promise((resolve) => setTimeout(resolve, 5000))]),
    [],
  );
  const signedInFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init);
      if (res.status !== 401) return res;
      await refreshSignIn().catch(() => {}); // the second answer shows whether it worked
      return fetch(url, init);
    },
    [refreshSignIn],
  );
  return { signedInFetch, refreshSignIn };
}

/** Only the status is wanted, so the request is dropped as soon as it is known. */
async function statusOf(url: string): Promise<number> {
  const done = new AbortController();
  const timer = setTimeout(() => done.abort(), 10_000);
  try {
    return (await fetch(url, { signal: done.signal })).status;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
    done.abort();
  }
}

/** Follows the reply `runId` and returns what to show of it. Following stops when the id changes or the page closes. */
export function useRun(runId: string | null, refreshSignIn: () => Promise<unknown>, onEnd: (end: RunEnd) => void, onGone: () => void): RunView {
  const [current, setCurrent] = useState<{ runId: string; view: RunView } | null>(null);
  const handlers = useRef({ onEnd, onGone });
  useEffect(() => {
    handlers.current = { onEnd, onGone };
  });

  useEffect(() => {
    if (!runId) return;
    const follower = new RunFollower(runId, {
      open: (url) => new EventSource(url),
      check: statusOf,
      refreshSignIn,
      steady: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      onView: (view) => setCurrent({ runId, view }),
      onEnd: (end) => handlers.current.onEnd(end),
      onGone: () => handlers.current.onGone(),
    });
    return () => follower.close();
  }, [runId, refreshSignIn]);

  return current && current.runId === runId ? current.view : START;
}
