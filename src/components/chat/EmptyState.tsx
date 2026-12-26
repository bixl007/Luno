"use client";

import { Calculator, FileText, Newspaper, PenLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Composer, type ComposerExtras } from "./Composer";

const SAMPLE_FILE = `month,rent,food,travel,other
January,900,310,60,120
February,900,280,45,90
March,900,335,410,150
April,900,300,70,95
May,900,320,55,480
June,900,365,620,210
`;

/** Each shows something else Luno can do, and is sent as it is when tapped. */
const SUGGESTIONS: { icon: typeof Newspaper; label: string; prompt: string; needsWeb?: true; file?: { name: string; text: string } }[] = [
  { icon: Newspaper, label: "Today's top news", prompt: "What are the top three news stories in the world today?", needsWeb: true },
  { icon: FileText, label: "Read a sample budget file", prompt: "Which two months cost the most in this file, and what made them expensive?", file: { name: "sample-budget.csv", text: SAMPLE_FILE } },
  { icon: Calculator, label: "Work out a loan", prompt: "I borrow 250,000 at 8.5% interest a year and pay it back monthly over 5 years. What is the monthly payment, and how much interest do I pay in total?" },
  { icon: PenLine, label: "Write a polite email", prompt: "Write a short, polite email asking my landlord to repair a leaking kitchen tap this week." },
];

type EmptyStateProps = {
  name?: string | null;
  input: string;
  onInputChange: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  disabled: boolean;
  extras: ComposerExtras;
};

function greeting() {
  const hour = new Date().getHours();
  if (hour < 5) return "Burning the midnight oil";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function EmptyState({ name, input, onInputChange, onSubmit, disabled, extras }: EmptyStateProps) {
  const isPrivate = extras.privacy?.isPrivate;
  const composer = useRef<HTMLDivElement>(null);
  const [isAddingFile, setIsAddingFile] = useState(false);
  const send = () => composer.current?.querySelector("form")?.requestSubmit();

  // Reading a file takes a moment, so its question is sent once the file is in the box.
  useEffect(() => {
    if (!isAddingFile || extras.attachments.length === 0) return;
    setIsAddingFile(false);
    send();
  }, [isAddingFile, extras.attachments.length]);

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col justify-center px-4 pb-16">
      <h1 className="font-display animate-fade-up text-center text-4xl leading-tight text-foreground sm:text-5xl" suppressHydrationWarning>
        {greeting()}
        {name ? <>, <span className="text-brand">{name}</span></> : null}
      </h1>
      <p className="mt-3 animate-fade-up text-center text-base text-muted-foreground [animation-delay:80ms]">
        What can I help you think through today?
      </p>

      <div ref={composer} className="mt-10 animate-fade-up [animation-delay:160ms]">
        <Composer
          value={input}
          onChange={onInputChange}
          onSubmit={onSubmit}
          disabled={disabled}
          extras={extras}
          placeholder={isPrivate ? "Ask anything." : "Ask anything. Luno searches the web when it needs to."}
          autoFocus
        />
        {isPrivate && (
          <p className="mt-3 text-center text-xs text-muted-foreground" role="status">
            Private chat: answered by Groq only, without web search, and deleted 24 hours after its last message.
          </p>
        )}
      </div>

      {/* Kept in place while there is something in the box, which a suggestion would replace. */}
      <ul className={cn("mt-5 flex animate-fade-up flex-wrap justify-center gap-2 [animation-delay:240ms]", (input.trim() || extras.attachments.length > 0) && "invisible")}>
        {SUGGESTIONS.filter(({ needsWeb }) => !(needsWeb && isPrivate)).map(({ icon: Icon, label, prompt, file }) => (
          <li key={label}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onInputChange(prompt);
                if (!file) return send();
                setIsAddingFile(true);
                extras.onAttach([new File([file.text], file.name, { type: "text/csv" })]);
              }}
              className="flex items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:border-border-strong hover:bg-accent hover:text-foreground"
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              {label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
