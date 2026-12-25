"use client";

import { ExternalLink } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { isNotFound } from "./citations";
import { hostname } from "./sources";
import type { Source } from "./types";

export const Cited = createContext<{ sources: Source[]; content: string }>({ sources: [], content: "" });

const WIDTH = 320;
const MARGIN = 12;

/** The small number beside a claim. Pointing at it or pressing it shows the page it stands for. */
export function Citation({ n, at }: { n: number; at: number }) {
  const { sources, content } = useContext(Cited);
  const source = sources.find((s) => s.n === n);
  const button = useRef<HTMLButtonElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [place, setPlace] = useState<React.CSSProperties | null>(null);
  const isOpen = place !== null;

  const close = () => {
    clearTimeout(closing.current);
    setPlace(null);
  };
  const closeSoon = () => {
    closing.current = setTimeout(close, 150); // time to move onto the card
  };
  const open = () => {
    clearTimeout(closing.current);
    const { left, top, bottom } = button.current!.getBoundingClientRect();
    const width = Math.min(WIDTH, window.innerWidth - 2 * MARGIN);
    setPlace({
      width,
      left: Math.max(MARGIN, Math.min(left - 24, window.innerWidth - width - MARGIN)),
      ...(top > window.innerHeight / 2 ? { bottom: window.innerHeight - top + 6 } : { top: bottom + 6 }),
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.activeElement === link.current) button.current?.focus();
      close();
    };
    const onPress = (e: PointerEvent) => {
      if (!(e.target as Element).closest("[data-citation]")) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
      window.removeEventListener("scroll", close, true);
    };
  }, [isOpen]);
  useEffect(() => () => clearTimeout(closing.current), []);

  if (!source) return <>[{n}]</>;
  const notFound = isNotFound(source, content, at);
  return (
    <>
      <button
        ref={button}
        type="button"
        data-citation
        aria-expanded={isOpen}
        aria-label={`Source ${n}: ${source.title}${notFound ? ", not found in the cited page" : ""}`}
        onPointerEnter={(e) => e.pointerType === "mouse" && open()}
        onPointerLeave={(e) => e.pointerType === "mouse" && closeSoon()}
        onClick={(e) => {
          open();
          if (e.detail === 0) setTimeout(() => link.current?.focus()); // pressed with the keyboard
        }}
        className={cn(
          "mx-0.5 inline-grid h-4 min-w-4 -translate-y-1 place-items-center rounded px-1 text-[10px] leading-none font-medium tabular-nums transition-colors",
          notFound ? "bg-destructive-soft text-destructive" : "bg-brand-soft text-brand hover:bg-brand hover:text-brand-foreground",
        )}
      >
        {n}
      </button>
      {place &&
        createPortal(
          <div
            data-citation
            role="group"
            aria-label={`Source ${n}`}
            style={place}
            onPointerEnter={() => clearTimeout(closing.current)}
            onPointerLeave={(e) => e.pointerType === "mouse" && closeSoon()}
            className="fixed z-50 animate-fade-in rounded-xl border border-border-strong bg-popover p-3 text-sm text-popover-foreground shadow-lg"
          >
            <a ref={link} href={source.url} target="_blank" rel="noopener noreferrer" className="flex items-start gap-1.5 font-medium hover:underline">
              <span className="line-clamp-2 min-w-0 flex-1 break-words">{source.title}</span>
              <ExternalLink className="mt-1 size-3 shrink-0 text-subtle-foreground" aria-hidden />
            </a>
            <p className="mt-0.5 truncate text-xs text-subtle-foreground">{[source.site || hostname(source.url), source.date].filter(Boolean).join(" · ")}</p>
            {notFound && <p className="mt-2 rounded-md bg-destructive-soft px-2 py-1 text-xs text-destructive">The figure in this sentence was not found in the cited page.</p>}
            {source.excerpt && <p className="mt-2 line-clamp-6 border-l-2 border-border-strong pl-2.5 text-xs leading-5 whitespace-pre-line break-words text-muted-foreground">{source.excerpt}</p>}
          </div>,
          document.body,
        )}
    </>
  );
}
