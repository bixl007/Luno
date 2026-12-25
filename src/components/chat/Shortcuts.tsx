"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const OFF_KEY = "luno.shortcuts";
const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable=false])";

const MESSAGE_BOX = 'textarea[aria-label="Message Luno"]';

const focusMessageBox = () => document.querySelector<HTMLTextAreaElement>(MESSAGE_BOX)?.focus();

type ShortcutsProps = {
  /** The list is on screen. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNewChat: () => void;
  onSearch: () => void;
  onStop: () => void;
};

/**
 * Single keys without Ctrl, Alt or Cmd, so that no browser shortcut is replaced. They do nothing while someone types or a
 * dialog is open, and can be switched off, because speech input and some assistive tools press letters by themselves.
 */
export function Shortcuts({ open, onOpenChange, onNewChat, onSearch, onStop }: ShortcutsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [enabled, setEnabled] = useState(true);

  const shortcuts = [
    { key: "n", label: "New chat", run: onNewChat },
    { key: "s", label: "Search chats", run: onSearch },
    { key: "m", label: "Write a message", run: focusMessageBox },
    { key: "x", label: "Stop the reply", run: onStop },
    { key: "?", label: "Show this list", run: () => onOpenChange(true) },
  ];
  const current = useRef(shortcuts);
  current.current = shortcuts;

  useEffect(() => {
    try {
      setEnabled(localStorage.getItem(OFF_KEY) !== "off");
    } catch {
      // Storage can be blocked; the shortcuts stay on.
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      if (document.querySelector("dialog[open]")) return;
      if (target?.closest(EDITABLE)) {
        // The box has the focus when a page opens. Escape leaves it, so that the other keys can be used.
        if (e.key === "Escape" && target.matches(MESSAGE_BOX)) (target as HTMLElement).blur();
        return;
      }
      const found = current.current.find(({ key }) => key === (e.shiftKey ? e.key : e.key.toLowerCase()));
      if (!found) return;
      e.preventDefault(); // the letter would be typed into the box that gets the focus
      found.run();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      onClose={() => onOpenChange(false)}
      onClick={(e) => {
        if (e.target === dialog.current) onOpenChange(false);
      }}
      aria-labelledby="shortcuts-title"
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-border bg-popover p-0 text-popover-foreground shadow-lg backdrop:bg-foreground/30 backdrop:backdrop-blur-[2px] open:animate-pop-in"
    >
      <div className="p-6">
        <h2 id="shortcuts-title" className="text-base font-semibold">Keyboard shortcuts</h2>
        <dl className="mt-4 space-y-2.5 text-sm">
          {[...shortcuts, { key: "Esc", label: "Leave the message box" }].map(({ key, label }) => (
            <div key={key} className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">{label}</dt>
              <dd><kbd className="rounded-md border border-border-strong bg-secondary px-2 py-0.5 font-mono text-xs text-secondary-foreground">{key.length === 1 ? key.toUpperCase() : key}</kbd></dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-xs leading-relaxed text-subtle-foreground">They wait while you type, so press Esc first when the cursor is in the message box.</p>
        <div className="mt-5 flex items-center justify-between gap-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => {
                setEnabled(e.target.checked);
                try {
                  localStorage.setItem(OFF_KEY, e.target.checked ? "on" : "off");
                } catch {
                  // Not remembered across visits.
                }
              }}
              className="size-4 accent-brand"
            />
            Use shortcuts
          </label>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
        </div>
      </div>
    </dialog>
  );
}
