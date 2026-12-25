"use client";

import { ChevronRight, Keyboard, PanelLeftClose, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Logo } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { notify } from "@/components/ui/Toaster";
import { cn } from "@/lib/utils";
import { groupChats } from "./chatGroups";
import { ChatRow } from "./ChatRow";
import { Shortcuts } from "./Shortcuts";
import type { Chat } from "./types";
import { useSignedInFetch } from "./useRun";

const SEARCH_DELAY_MS = 250;

type SidebarProps = {
  chats: Chat[];
  loading: boolean;
  selectedId: number | null;
  /** Mobile drawer. */
  open: boolean;
  /** Desktop: hides the column. */
  collapsed: boolean;
  onNewChat: () => void;
  onSelect: (chat: Chat) => void;
  onDelete: (chat: Chat) => void;
  /** A chat was renamed or pinned, and the server has saved it. */
  onChanged: (id: number, change: { title?: string; pinned?: boolean }) => void;
  onOpen: () => void;
  onClose: () => void;
  onCollapse: () => void;
  onOpenSettings: () => void;
  onStop: () => void;
};

export function Sidebar({ chats, loading, selectedId, open, collapsed, onNewChat, onSelect, onDelete, onChanged, onOpen, onClose, onCollapse, onOpenSettings, onStop }: SidebarProps) {
  const { signedInFetch } = useSignedInFetch();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Chat[] | "loading" | "failed">("loading");
  const [areShortcutsOpen, setAreShortcutsOpen] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const wanted = query.trim();

  // Also after the list has changed, so that the results show a new name and lose a deleted chat.
  useEffect(() => {
    if (!wanted) return setFound("loading");
    let isOld = false;
    const timer = setTimeout(async () => {
      const res = await signedInFetch(`/api/chat?q=${encodeURIComponent(wanted)}`).catch(() => null);
      const results = res?.ok ? await res.json().catch(() => "failed") : "failed";
      if (!isOld) setFound(results);
    }, SEARCH_DELAY_MS);
    return () => {
      isOld = true;
      clearTimeout(timer);
    };
  }, [wanted, chats, signedInFetch]);

  async function change(chat: Chat, to: { title?: string; pinned?: boolean }) {
    const res = await signedInFetch(`/api/chat/${chat.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(to) }).catch(() => null);
    if (res?.ok) onChanged(chat.id, to);
    else notify.error(to.title ? "Couldn't rename that chat. Please try again." : "Couldn't change the pin. Please try again.", 3000);
  }

  const groups = !wanted ? groupChats(chats) : Array.isArray(found) ? [{ name: "Results", chats: found }] : [];
  const note =
    wanted && found === "loading" ? "Searching…"
    : wanted && found === "failed" ? "The search didn't work. Please try again."
    : wanted && groups[0].chats.length === 0 ? "No chat contains that."
    : !wanted && chats.length === 0 ? "No conversations yet. Start one and it will show up here."
    : null;

  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-foreground/30 backdrop-blur-[2px] animate-fade-in md:hidden" onClick={onClose} aria-hidden />}
      <aside
        aria-label="Conversations"
        className={cn(
          "fixed inset-y-0 left-0 z-40 w-72 shrink-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-transform duration-300 ease-out-soft md:static md:translate-x-0 md:transition-[margin]",
          open ? "translate-x-0" : "-translate-x-full",
          collapsed && "md:-ml-72",
        )}
        inert={collapsed ? true : undefined}
      >
        <div className="flex h-full flex-col">
          <div className="flex h-14 items-center justify-between px-4">
            <Logo />
            <button
              type="button"
              onClick={onClose}
              className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-foreground md:hidden"
              aria-label="Close sidebar"
            >
              <X className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={onCollapse}
              className="hidden size-8 place-items-center rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-foreground md:grid"
              aria-label="Collapse sidebar"
            >
              <PanelLeftClose className="size-4" aria-hidden />
            </button>
          </div>

          <div className="px-3 pb-2">
            <button
              type="button"
              onClick={onNewChat}
              className="flex h-9 w-full items-center gap-2 rounded-lg border border-border-strong bg-card px-3 text-sm font-medium text-foreground shadow-xs transition-colors hover:bg-accent"
            >
              <Plus className="size-4" aria-hidden />
              New chat
            </button>
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle-foreground" aria-hidden />
              <input
                ref={searchBox}
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (!Array.isArray(found)) setFound("loading");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !e.nativeEvent.isComposing) setQuery("");
                }}
                maxLength={200}
                placeholder="Search chats"
                aria-label="Search chats"
                // 16 px on small screens: iOS zooms into a box with smaller text.
                className="h-9 w-full rounded-lg border border-transparent bg-sidebar-accent/60 pr-2 pl-9 text-base text-foreground placeholder:text-subtle-foreground focus:border-ring focus:bg-card focus:outline-none md:text-sm"
              />
            </div>
          </div>

          <nav className="scrollbar-quiet min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-3" aria-label="Chats">
            <p className={note && !(loading && !wanted) ? "px-3 py-2 text-sm leading-relaxed text-subtle-foreground" : "sr-only"} role="status">
              {loading && !wanted ? "" : (note ?? (wanted ? `${groups[0].chats.length} found` : ""))}
            </p>
            {loading && !wanted ? (
              <ul className="space-y-1 px-1" aria-hidden>
                {[68, 84, 52, 76, 60].map((w, i) => (
                  <li key={i} className="flex h-9 items-center px-2">
                    <span className="h-3 animate-pulse rounded bg-muted" style={{ width: `${w}%` }} />
                  </li>
                ))}
              </ul>
            ) : (
              groups.map((group) => (
                <section key={group.name} aria-label={group.name} className="mb-3">
                  <h2 className="px-3 pt-1 pb-1.5 text-xs font-medium text-subtle-foreground">{group.name}</h2>
                  <ul className="space-y-0.5">
                    {group.chats.map((chat) => (
                      <ChatRow key={chat.id} chat={chat} active={selectedId === chat.id} onSelect={() => onSelect(chat)} onDelete={() => onDelete(chat)} onChange={(to) => change(chat, to)} />
                    ))}
                  </ul>
                </section>
              ))
            )}
          </nav>

          <div className="space-y-2 border-t border-sidebar-border p-3">
            <button
              type="button"
              onClick={onOpenSettings}
              className="group flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand transition-transform group-hover:scale-105">
                <SlidersHorizontal className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">Personalise</span>
                <span className="block truncate text-xs text-subtle-foreground">Style, voice and Chopper</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-subtle-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => setAreShortcutsOpen(true)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-subtle-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground [@media(hover:none)]:hidden"
            >
              <Keyboard className="size-4" aria-hidden />
              Keyboard shortcuts
            </button>
            <div className="flex items-center justify-between px-2 sm:hidden">
              <span className="text-xs text-subtle-foreground">Theme</span>
              <ThemeToggle />
            </div>
          </div>
        </div>
      </aside>
      <Shortcuts
        open={areShortcutsOpen}
        onOpenChange={setAreShortcutsOpen}
        onNewChat={onNewChat}
        onSearch={() => {
          onOpen();
          setTimeout(() => searchBox.current?.focus()); // once the sidebar is there
        }}
        onStop={onStop}
      />
    </>
  );
}
