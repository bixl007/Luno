import type { Source } from "./types";

type Node = { type: string; value?: string; children?: Node[]; position?: { start: { offset?: number } }; data?: object };

const CITATION = /\[(\d{1,3}(?: ?[,;] ?\d{1,3})*|\d{1,3} ?[-–] ?\d{1,3})\]/g;

/** The numbers in `2`, `1, 2` or `1-3`. */
function numbersIn(text: string): number[] {
  const ns = text.split(/\D+/).map(Number);
  if (!/[-–]/.test(text)) return ns;
  const [first, last] = ns;
  return first < last && last - first < 20 ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [];
}

/**
 * A remark plugin that turns `[2]` in running text into a `cite` element, if a source has that number. Code and links
 * stay as they are, because only text outside them is looked at.
 */
export function remarkCitations({ known }: { known: Set<number> }) {
  const visit = (node: Node) => {
    if (!node.children || node.type === "link" || node.type === "linkReference") return;
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== "text") {
        visit(child);
        return [child];
      }
      const text = child.value!;
      const start = child.position?.start.offset ?? 0;
      const parts: Node[] = [];
      let from = 0;
      for (const match of text.matchAll(CITATION)) {
        const ns = numbersIn(match[1]);
        if (!ns.length || !ns.every((n) => known.has(n))) continue;
        if (match.index > from) parts.push({ type: "text", value: text.slice(from, match.index) });
        for (const n of ns) {
          parts.push({ type: "citation", data: { hName: "cite", hProperties: { dataN: n, dataAt: start + match.index } }, children: [{ type: "text", value: `[${n}]` }] });
        }
        from = match.index + match[0].length;
      }
      if (from < text.length) parts.push({ type: "text", value: text.slice(from) });
      return parts;
    });
  };
  return (tree: unknown) => visit(tree as Node);
}

/** Whether the sentence around the citation at `at` takes a figure from this page that the page does not have. */
export function isNotFound(source: Source, content: string, at: number): boolean {
  return (source.claims ?? []).some(({ quote, status }) => {
    if (status !== "notFound") return false;
    for (let start = content.indexOf(quote); start !== -1 && start <= at; start = content.indexOf(quote, start + 1)) {
      if (at <= start + quote.length + 8) return true; // the citation can stand just after the sentence
    }
    return false;
  });
}
