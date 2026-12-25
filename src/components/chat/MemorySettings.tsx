"use client";

import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Memory = { id: number; text: string };

/** What Luno was asked to remember, with a button to delete each. Deleting takes effect at once, not with Save. */
export function MemorySettings({ open }: { open: boolean }) {
  const [memories, setMemories] = useState<Memory[] | null>(null);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setError("");
    fetch("/api/memories")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((list) => current && setMemories(list))
      .catch(() => current && setError("Couldn't load what Luno remembers. Close this window and open it again."));
    return () => {
      current = false;
    };
  }, [open]);

  async function remove(id: number) {
    setDeleting(id);
    setError("");
    const res = await fetch(`/api/memories/${id}`, { method: "DELETE" }).catch(() => null);
    // 404: already deleted, for example in another tab.
    if (res?.ok || res?.status === 404) {
      setMemories((list) => list?.filter((memory) => memory.id !== id) ?? null);
      box.current?.focus(); // the button that had it is gone
    } else setError("Couldn't delete that. Please try again.");
    setDeleting(null);
  }

  return (
    <div ref={box} tabIndex={-1} role="group" aria-label="What Luno remembers" className="space-y-2 outline-none">
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {memories?.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet. Ask Luno in a chat to remember something.</p>}
      {memories && memories.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {memories.map(({ id, text }) => (
            <li key={id} className="flex items-start gap-3 py-2 pr-2 pl-3">
              <span className="min-w-0 flex-1 py-1 text-sm break-words">{text}</span>
              <button
                type="button"
                disabled={deleting !== null}
                onClick={() => remove(id)}
                aria-label={`Forget: ${text}`}
                title="Forget this"
                className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-destructive disabled:opacity-40"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
