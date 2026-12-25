import { findCitations } from "@/lib/ai/citations";
import type { Source } from "./types";

type Node = { type: string; value?: string; children?: Node[]; position?: { start: { offset?: number }; end: { offset?: number } }; data?: object };

/** A remark plugin that turns each citation of a numbered source, such as `[2]` or `[1, 3]`, into `cite` elements. Other brackets stay as they are. */
export function remarkCitations({ content, sources }: { content: string; sources: Source[] }) {
  const citations = findCitations(content, sources.flatMap(({ n }) => (n === undefined ? [] : [{ n }])));
  const split = (node: Node): Node[] => {
    const { start, end } = node.position ?? {};
    const text = node.value!;
    const parts: Node[] = [];
    let from = 0;
    for (const citation of citations) {
      if (citation.start < (start?.offset ?? 0) || citation.end > (end?.offset ?? 0)) continue;
      const mark = content.slice(citation.start, citation.end);
      const at = text.indexOf(mark, from);
      if (at === -1) continue;
      if (at > from) parts.push({ type: "text", value: text.slice(from, at) });
      for (const n of citation.ns) parts.push({ type: "citation", data: { hName: "cite", hProperties: { dataN: n, dataAt: citation.start } }, children: [{ type: "text", value: `[${n}]` }] });
      from = at + mark.length;
    }
    if (from < text.length) parts.push({ type: "text", value: text.slice(from) });
    return parts;
  };
  const visit = (node: Node) => {
    node.children = node.children?.flatMap((child) => {
      if (child.type === "text") return split(child);
      visit(child);
      return [child];
    });
  };
  return (tree: unknown) => {
    if (citations.length) visit(tree as Node);
  };
}

/**
 * Whether a number in the sentence around the citation at `at` could not be matched to this page. That does not make the
 * number wrong: the match is a simple one and misses some that are there.
 */
export function isUnmatched(source: Source, content: string, at: number): boolean {
  return (source.claims ?? []).some(({ quote, status }) => {
    if (status !== "notFound") return false;
    for (let start = content.indexOf(quote); start !== -1 && start <= at; start = content.indexOf(quote, start + 1)) {
      if (at <= start + quote.length + 8) return true; // the citation can stand just after the sentence
    }
    return false;
  });
}
