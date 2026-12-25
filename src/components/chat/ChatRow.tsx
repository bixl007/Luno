"use client";

import { Lock, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { Chat } from "./types";

type ChatRowProps = {
  chat: Chat;
  active: boolean;
  onSelect: () => void;
  onDelete: () => void;
  onChange: (change: { title?: string; pinned?: boolean }) => void;
};

const action = "grid size-7 place-items-center rounded-md text-subtle-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground";

/** One chat in the sidebar. Its buttons appear on hover and focus, and are always there on a touch screen. */
export function ChatRow({ chat, active, onSelect, onDelete, onChange }: ChatRowProps) {
  const [isRenaming, setIsRenaming] = useState(false);
  const open = useRef<HTMLButtonElement>(null);
  const isDone = useRef(false); // leaving the box by Enter or Escape also blurs it
  const title = chat.title || "Untitled chat";

  if (isRenaming) {
    const finish = (value: string | null, backToRow = true) => {
      if (isDone.current) return;
      isDone.current = true;
      const next = value?.trim();
      if (next && next !== chat.title) onChange({ title: next });
      setIsRenaming(false);
      if (backToRow) setTimeout(() => open.current?.focus());
    };
    return (
      <li className="px-1">
        <input
          autoFocus
          defaultValue={chat.title ?? ""}
          maxLength={100}
          aria-label={`New name for ${title}`}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") finish(e.currentTarget.value);
            if (e.key === "Escape") finish(null);
          }}
          onBlur={(e) => finish(e.target.value, false)}
          // 16 px on small screens: iOS zooms into a box with smaller text.
          className="h-9 w-full rounded-lg border border-ring bg-card px-2 text-base text-foreground outline-none md:text-sm"
        />
      </li>
    );
  }

  return (
    <li className="group relative">
      <button
        ref={open}
        type="button"
        onClick={onSelect}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-9 w-full items-center rounded-lg px-3 text-left text-sm transition-colors group-focus-within:pr-24 group-hover:pr-24 [@media(hover:none)]:pr-24",
          active ? "bg-sidebar-accent font-medium text-foreground" : "text-sidebar-foreground hover:bg-sidebar-accent/60",
        )}
      >
        {chat.isPrivate && <Lock className="mr-2 size-3.5 shrink-0 text-subtle-foreground" aria-label="Private" />}
        <span className="truncate">{title}</span>
      </button>
      <div className="absolute top-1/2 right-1 flex -translate-y-1/2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
        <button type="button" onClick={() => onChange({ pinned: !chat.pinned })} aria-label={`${chat.pinned ? "Unpin" : "Pin"} ${title}`} className={action}>
          {chat.pinned ? <PinOff className="size-3.5" aria-hidden /> : <Pin className="size-3.5" aria-hidden />}
        </button>
        <button type="button" onClick={() => {
            isDone.current = false;
            setIsRenaming(true);
          }} aria-label={`Rename ${title}`} className={action}>
          <Pencil className="size-3.5" aria-hidden />
        </button>
        <button type="button" onClick={onDelete} aria-label={`Delete ${chat.title || "untitled chat"}`} className={cn(action, "hover:bg-destructive-soft hover:text-destructive")}>
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      </div>
    </li>
  );
}
