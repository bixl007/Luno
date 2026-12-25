import type { Source } from "@/lib/engine/types";
import type { Message } from "./types";

const isWebPage = (url: unknown) => typeof url === "string" && /^https?:\/\//i.test(url);

/** The pages saved with a message that can be linked to. */
export const savedSources = (message: Message): Source[] => (message.sources ?? []).filter((s) => isWebPage(s.url));

// Older messages hold their sources in the text: "---\n**Sources**\n- [title](url)".
const SOURCES_MARKER = "**Sources**\n";

function sourcesInText(content: string): Source[] {
  const at = content.lastIndexOf(SOURCES_MARKER);
  if (at === -1) return [];
  return [...content.slice(at).matchAll(/^- \[(.+?)\]\((https?:\/\/[^\s)]+)\)/gm)].map(([, title, url]) => ({ title, url }));
}

/** Every page Luno used in these messages, each once. */
export function sourcesIn(messages: Message[]): Source[] {
  const found = new Map<string, Source>();
  for (const m of messages) {
    if (m.role === "user") continue;
    const saved = savedSources(m);
    for (const source of saved.length ? saved : sourcesInText(m.content)) if (!found.has(source.url)) found.set(source.url, source);
  }
  return [...found.values()];
}

export function hostname(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
