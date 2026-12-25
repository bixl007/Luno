"use client";

import { ChevronLeft, ChevronRight, Copy, Download, FileText, ImageIcon, Pencil, RotateCcw, Square, Volume2 } from "lucide-react";
import { memo, useState } from "react";
import { kindOf } from "@/lib/attachments";
import { LogoMark } from "@/components/brand/Logo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import ChatMessage from "./ChatMessage";
import { hostname, savedSources } from "./sources";
import { LiveActivity, PythonResults, SavedActivity } from "./Steps";
import type { Message, PythonOutput } from "./types";

type MessageBubbleProps = {
  message: Message;
  index: number;
  isListening: boolean;
  onCopy: (text: string) => void;
  onCopyCode: (code: string, language?: string) => Promise<void>;
  onSpeak: (text: string, index: number) => void;
  onExport: (text: string, index: number) => void;
  /** Whether another answer or question can be started now. */
  canBranch: boolean;
  onRetry: (message: Message) => void;
  /** Resolves to false when the new question was not accepted and only the editor holds it. */
  onEdit: (message: Message, text: string) => Promise<boolean>;
  onShowBranch: (id: number) => void;
  load: (url: string) => Promise<Response>;
  /** What Python printed in this page, by run and step. */
  results: Record<string, PythonOutput>;
};

const actionsStyle = "mt-2 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100";

/** `< 2 of 3 >` between the versions of a question or an answer. */
function Branches({ message, canBranch, onShowBranch }: Pick<MessageBubbleProps, "message" | "canBranch" | "onShowBranch">) {
  const { id, siblings = [] } = message;
  const at = siblings.indexOf(id!);
  if (siblings.length < 2 || at === -1) return null;
  const step = (to: number, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      aria-label={label}
      disabled={!canBranch || siblings[to] === undefined}
      onClick={() => onShowBranch(siblings[to])}
      className="grid size-6 place-items-center rounded-md hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
    >
      {icon}
    </button>
  );
  return (
    <div className="flex items-center text-xs text-subtle-foreground tabular-nums">
      {step(at - 1, "Previous version", <ChevronLeft className="size-3.5" aria-hidden />)}
      {at + 1} of {siblings.length}
      {step(at + 1, "Next version", <ChevronRight className="size-3.5" aria-hidden />)}
    </div>
  );
}

function EditQuestion({ text, onSave, onCancel }: { text: string; onSave: (text: string) => Promise<boolean>; onCancel: () => void }) {
  const [value, setValue] = useState(text);
  const canSave = value.trim().length > 0 && value !== text;
  const save = async () => {
    if (canSave && (await onSave(value))) onCancel();
  };
  return (
    <form
      autoComplete="off"
      className="w-full min-w-0 rounded-2xl border border-border-strong bg-card p-3 focus-within:border-ring"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <textarea
        autoFocus
        onFocus={(e) => e.currentTarget.setSelectionRange(text.length, text.length)}
        rows={Math.min(10, value.split("\n").length + 1)}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
        aria-label="Edit your question"
        className="block w-full resize-none bg-transparent text-[15px] leading-7 text-foreground outline-none"
      />
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!canSave}>Ask again</Button>
      </div>
    </form>
  );
}

function ActionButton({ label, onClick, active, children }: { label: string; onClick: () => void; active?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "grid size-7 place-items-center rounded-md text-subtle-foreground transition-colors hover:bg-accent hover:text-foreground",
        active && "bg-brand-soft text-brand hover:bg-brand-soft hover:text-brand",
      )}
    >
      {children}
    </button>
  );
}

function MessageBubbleView({ message, index, isListening, onCopy, onCopyCode, onSpeak, onExport, canBranch, onRetry, onEdit, onShowBranch, load, results }: MessageBubbleProps) {
  /** The question whose editor is open. After a switch of version another question can stand here. */
  const [editing, setEditing] = useState<number | null>(null);
  const isEditing = editing !== null && (message.id === undefined || message.id === editing); // it has no id while it is sent
  const hasVersions = (message.siblings?.length ?? 0) > 1;
  const isUser = message.role === "user";
  const content = message.content;
  const sources = savedSources(message);

  if (isUser) {
    return (
      <div className="group flex justify-end animate-fade-in">
        <div className={cn("flex max-w-[85%] flex-col items-end gap-1.5", isEditing && "w-full")}>
          {message.attachments && message.attachments.length > 0 && (
            <ul className="flex flex-wrap justify-end gap-1.5" aria-label="Attached files">
              {message.attachments.map((file, i) => (
                <li key={i} className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 text-xs text-muted-foreground">
                  {kindOf(file.mimeType) === "image" ? <ImageIcon className="size-3.5" aria-hidden /> : <FileText className="size-3.5" aria-hidden />}
                  <span className="max-w-48 truncate">{file.name}</span>
                </li>
              ))}
            </ul>
          )}
          {isEditing ? (
            <EditQuestion text={content} onSave={(text) => onEdit(message, text)} onCancel={() => setEditing(null)} />
          ) : content && (
            <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-secondary px-4 py-2.5 text-[15px] leading-7 text-foreground">
              {content}
            </div>
          )}
          {!isEditing && message.id !== undefined && (
            <div className={cn(actionsStyle, "mt-0", hasVersions && "opacity-100")}>
              <Branches message={message} canBranch={canBranch} onShowBranch={onShowBranch} />
              {canBranch && (
                <ActionButton label="Edit question" onClick={() => setEditing(message.id!)}>
                  <Pencil className="size-3.5" aria-hidden />
                </ActionButton>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="group flex items-start gap-3.5 animate-fade-in">
      <div className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border border-border bg-card text-foreground">
        <LogoMark className="size-4" />
      </div>
      <div className="min-w-0 flex-1">
        {message.live ? (
          <>
            <LiveActivity status={content ? null : message.status} activity={message.activity ?? []} />
            <PythonResults runId={message.runId} results={results} />
          </>
        ) : (
          message.runId && <SavedActivity runId={message.runId} ranPython={message.ranPython} results={results} load={load} />
        )}
        {(content || !message.live) && (
          <div data-message-index={index}>
            {content ? <ChatMessage message={content} sources={sources} onCopyCode={onCopyCode} /> : <p className="py-1 text-sm text-muted-foreground">Stopped before an answer was written.</p>}
            {sources.length > 0 && (
              <section className="mt-5 border-t border-border pt-3 text-sm" aria-label="Sources">
                <p className="mb-1.5 text-xs font-medium text-subtle-foreground">Sources</p>
                <ul className="space-y-1">
                  {sources.map((s) => (
                    <li key={s.url} className="break-words">
                      {s.n !== undefined && <span className="mr-1.5 text-xs text-subtle-foreground tabular-nums">[{s.n}]</span>}
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-brand underline decoration-brand/35 underline-offset-[3px] transition-colors hover:decoration-brand">
                        {s.title || hostname(s.url)}
                      </a>
                      <span className="ml-2 text-xs text-subtle-foreground">{[s.site || hostname(s.url), s.date].filter(Boolean).join(" · ")}</span>
                      {s.claims?.some((claim) => claim.status === "notFound") && <span className="ml-2 text-xs text-subtle-foreground">a number couldn&apos;t be matched to the page we read</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
        {message.live && content && message.status && (
          <div className={cn("flex items-center gap-2.5 py-1 text-sm text-muted-foreground", content && "mt-2")} role="status" aria-live="polite">
            <span className="flex items-center gap-1" aria-hidden>
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-1.5 animate-dot rounded-full bg-brand" style={{ animationDelay: `${i * 0.15}s` }} />
              ))}
            </span>
            {message.status}
          </div>
        )}
        {!message.live && (
          <div className={cn(actionsStyle, "-ml-1.5", hasVersions && "opacity-100")}>
            {content && (
              <>
                <ActionButton label="Copy message" onClick={() => onCopy(content)}>
                  <Copy className="size-3.5" aria-hidden />
                </ActionButton>
                <ActionButton label={isListening ? "Stop reading" : "Read aloud"} active={isListening} onClick={() => onSpeak(content, index)}>
                  {isListening ? <Square className="size-3.5" aria-hidden /> : <Volume2 className="size-3.5" aria-hidden />}
                </ActionButton>
                <ActionButton label="Export as PDF" onClick={() => onExport(content, index)}>
                  <Download className="size-3.5" aria-hidden />
                </ActionButton>
              </>
            )}
            {canBranch && message.id !== undefined && (
              <ActionButton label="Answer again" onClick={() => onRetry(message)}>
                <RotateCcw className="size-3.5" aria-hidden />
              </ActionButton>
            )}
            <Branches message={message} canBranch={canBranch} onShowBranch={onShowBranch} />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * While a reply streams only the last message changes, so the others are not re-rendered (each one re-parses its
 * markdown and re-highlights its code). The handlers are left out of the comparison on purpose: they only read state
 * that the compared props already cover.
 */
export const MessageBubble = memo(
  MessageBubbleView,
  (a, b) => a.message === b.message && a.index === b.index && a.isListening === b.isListening && a.canBranch === b.canBranch && a.results === b.results,
);
