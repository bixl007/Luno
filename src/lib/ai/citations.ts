// Numbered sources, the citations of them in an answer, and the check of those citations. Pure: no clock, network or
// database, so the engine, the screen and the tests can all use it.
import type { SavedSource, Source, StepRow, ToolOutput } from "@/lib/engine/types";
import { cutText } from "@/lib/cutText";
import { figuresIn, lookFor, readPage, type Figure, type Page, type Presence } from "./figures";
import { pageKey, type SearchHit } from "./search/hit";

/** A page Luno read during a run. `excerpt` is every line of it the model was given, "" if that was not kept. */
export type NumberedSource = { n: number } & Omit<SearchHit, "kind">;

/** One sentence of the answer (`quote`, exactly as written) that takes a number or date from the source. */
export type Claim = SavedSource["claims"][number];

/** `[2]`, `[1, 2]` or `[1-3]` in an answer, from `start` to `end`, and the numbers of the sources it names. */
export type Citation = { start: number; end: number; ns: number[] };

/**
 * The pages found by a run's finished tool steps, numbered in the order they first appeared. Later steps never change a
 * number. A page found twice keeps its number, and its excerpt holds what was read both times.
 */
export function numberSources(steps: StepRow[]): NumberedSource[] {
  const numbered = new Map<string, NumberedSource>();
  for (const { kind, output } of [...steps].sort((a, b) => a.index - b.index)) {
    if (kind !== "tool" || !output || (output as ToolOutput).failed) continue;
    // A search's sources are its hits; other tools may only name theirs.
    for (const { title, url, site, date, excerpt = "" } of ((output as ToolOutput).sources ?? []) as (Source & Partial<SearchHit>)[]) {
      const known = numbered.get(pageKey(url));
      if (!known) numbered.set(pageKey(url), { n: numbered.size + 1, title, url, site: site ?? (URL.canParse(url) ? new URL(url).hostname : url), ...(date ? { date } : {}), excerpt });
      else if (!known.excerpt.includes(excerpt)) known.excerpt = [known.excerpt, excerpt].filter(Boolean).join("\n");
    }
  }
  return [...numbered.values()];
}

/** The answer without its citations. Their numbers belong to that answer's sources, and mean nothing in the next one. */
export function withoutCitations(text: string, sources: unknown): string {
  const numbered = (Array.isArray(sources) ? sources : []).filter((source): source is { n: number } => typeof source?.n === "number");
  return findCitations(text, numbered).reduceRight((rest, { start, end }) => rest.slice(0, start).replace(/ $/, "") + rest.slice(end), text);
}

const MAX_SAVED_CHARS = 1200;

/** The sources to save with a finished answer: checked, with a piece of the text that was read for those it cites. */
export function savedSources(steps: StepRow[], text: string, now = new Date()): SavedSource[] {
  const sources = checkCitations(text, numberSources(steps), now);
  const cited = new Set(findCitations(text, sources).flatMap(({ ns }) => ns));
  return sources.map((source) => ({ ...source, excerpt: cited.has(source.n) ? cutText(source.excerpt, MAX_SAVED_CHARS) : "" }));
}

const blank = (text: string) => " ".repeat(text.length);

/** The answer with code, formulas, links and addresses blanked out; every character keeps its place. */
function withoutCode(text: string): string {
  let fence = "";
  return text
    .split("\n")
    .map((line) => {
      const mark = /^[\s>]*(?:[-*+] +|\d+[.)] +)?(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = "";
        return blank(line);
      }
      if (mark && !mark[2].includes("`")) {
        fence = mark[1];
        return blank(line);
      }
      return line
        .replace(/``[^\n]*?``|`[^`]+`|\$\$.*?\$\$/g, blank)
        .replace(/!?\[[^\[\]]*\]\([^()]*(?:\([^()]*\)[^()]*)*\)|^\s{0,3}\[[^\[\]]+\]:\s.*$/g, blank)
        .replace(/https?:\/\/[^\s<>]+/g, blank);
    })
    .join("\n");
}

// Not after a backslash, or a name of one letter as in a[2].
const CITATION = /(?<!\\|(?<![\p{L}\p{N}_])[\p{L}_])\[(\d{1,3}(?: ?[,;] ?\d{1,3})*|\d{1,3} ?[-–] ?\d{1,3})\](?!\()/gu;

function citationsIn(visible: string, sources: { n: number }[]): Citation[] {
  const known = new Set(sources.map(({ n }) => n));
  return [...visible.matchAll(CITATION)].flatMap((match) => {
    let ns = match[1].split(/\D+/).map(Number);
    if (/[-–]/.test(match[1])) {
      const [first, last] = ns;
      ns = first < last && last - first < known.size ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [];
    }
    return ns.length && ns.every((n) => known.has(n)) ? [{ start: match.index, end: match.index + match[0].length, ns }] : [];
  });
}

/**
 * The citations in an answer's markdown, in order. Code, links and footnotes are not citations, nor is a number that no
 * source has: the screen shows those as the plain text they are.
 */
export const findCitations = (text: string, sources: { n: number }[]): Citation[] => citationsIn(withoutCode(text), sources);

// A full stop after these ends no sentence; after the second kind only when a number follows.
const TITLES = /(?<![\p{L}.])(?:mrs?|ms|dr|prof|st|vs|e\.g|i\.e|eg|ie|cf|gen|sen|rep|gov|lt|col|sgt|mt|\p{Lu})$/iu;
const BEFORE_NUMBER = /(?<![\p{L}.])(?:nos?|art|sec|fig|vol|pp?|c|ca|v|approx|est|rs|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)$/iu;
const SENTENCE_END = /[.!?…]+["'”’)*_]*(?=\s|\[|$)|[。！？।॥؟]+["'”’」』）)*_]*/gu;

/** Where the sentences of a line are. A citation after the full stop belongs to the sentence before it. */
function sentencesIn(line: string, offset: number, citations: Citation[]): { start: number; end: number }[] {
  const sentences: { start: number; end: number }[] = [];
  let start = 0;
  for (const match of line.matchAll(SENTENCE_END)) {
    let end = match.index + match[0].length;
    if (end <= start) continue;
    const next = line.slice(end, end + 40).trimStart();
    if (match[0][0] === ".") {
      const before = line.slice(Math.max(0, match.index - 12), match.index);
      const isInitial = /(?<![\p{L}.])\p{L}$/u.test(before) && !/\p{Lu}$/u.test(before);
      if (/^\p{Ll}/u.test(next) || (TITLES.test(before) && !isInitial) || (BEFORE_NUMBER.test(before) && /^[$€£₹]?\d/.test(next))) continue;
    }
    let after = end;
    for (const citation of citations) {
      if (citation.start - offset >= after && !line.slice(after, citation.start - offset).trim()) after = citation.end - offset;
    }
    // "[1] says that…" begins a sentence instead.
    if (!/^\s*\p{Ll}/u.test(line.slice(after, after + 10))) end = Math.max(end, after + (/^[.,;]/.exec(line.slice(after))?.[0].length ?? 0));
    sentences.push({ start: start + offset, end: end + offset });
    start = end;
  }
  if (line.slice(start).trim()) sentences.push({ start: start + offset, end: line.length + offset });
  return sentences;
}

const MAX_SENTENCE_CHARS = 1000;

/**
 * Checks the numbers and dates an answer takes from its sources, and returns every source with its claims. A claim is
 * "notFound" when its sentence cites the source for a figure that is not in the text Luno read, and "found" when every
 * figure is there, which does not make the claim true. Whenever that is in doubt (a figure that was counted, converted,
 * rounded or worked out from "tomorrow", a source whose text was not kept) there is no claim at all.
 * `now` is when the answer was written: the current date is not expected on a page.
 */
export function checkCitations(text: string, sources: NumberedSource[], now: Date): SavedSource[] {
  const saved = sources.map((source): SavedSource => ({ ...source, claims: [] }));
  const byNumber = new Map(saved.map((source) => [source.n, source]));
  const pages = new Map<number, Page>();
  const look = (figure: Figure, n: number): Presence => {
    const { title, date = "", url, excerpt } = byNumber.get(n)!;
    if (!pages.has(n)) pages.set(n, readPage([title, date, url, excerpt].join("\n")));
    const presence = lookFor(figure, pages.get(n)!, now);
    return presence === "absent" && !excerpt ? "unsure" : presence;
  };

  const visible = withoutCode(text);
  const citations = citationsIn(visible, sources);
  let offset = 0;
  let next = 0; // citations and lines are both in order
  for (const line of visible.split("\n")) {
    const first = next;
    while (next < citations.length && citations[next].start < offset + line.length) next++;
    const inLine = citations.slice(first, next);
    for (const { start, end } of inLine.length ? sentencesIn(line, offset, inLine) : []) {
      const cited = inLine.filter((citation) => citation.start >= start && citation.end <= end);
      if (!cited.length || end - start > MAX_SENTENCE_CHARS) continue;
      const statuses = checkSentence(visible, start, end, cited, look);
      const quote = text.slice(start, end).replace(/^[\s>#|]*(?:[-*+•]\s+|\d{1,3}[.)]\s+)?/, "").replace(/[\s|]+$/, "");
      for (const [n, status] of statuses) {
        const { claims } = byNumber.get(n)!;
        if (!claims.some((claim) => claim.quote === quote && claim.status === status)) claims.push({ quote, status });
      }
    }
    offset += line.length + 1;
  }
  return saved;
}

/** What can be said about each source a sentence cites. */
function checkSentence(visible: string, start: number, end: number, cited: Citation[], look: (figure: Figure, n: number) => Presence): Map<number, Claim["status"]> {
  // Citations side by side support the same words.
  const groups: Citation[] = [];
  for (const { start: from, end: to, ns } of cited) {
    const last = groups.at(-1);
    if (last && /^[\s,;]*(?:and|&)?\s*$/.test(visible.slice(last.end, from))) groups[groups.length - 1] = { start: last.start, end: to, ns: [...last.ns, ...ns] };
    else groups.push({ start: from, end: to, ns });
  }
  const all = [...new Set(groups.flatMap(({ ns }) => ns))];

  const statuses = new Map<number, Claim["status"]>();
  groups.forEach((group, i) => {
    const own = new Set(group.ns);
    let figures = figuresIn(visible.slice(i ? groups[i - 1].end : start, group.start));
    // "According to [1], revenue was 5 million."
    if (!figures.length && groups.length === 1) figures = figuresIn(visible.slice(group.end, end));
    if (!figures.length) return;

    const supporting = new Set<number>();
    const presences = figures.map((figure): Presence => {
      const seen = all.map((n) => ({ n, presence: look(figure, n) }));
      const ours = seen.filter(({ n }) => own.has(n));
      const having = ours.filter(({ presence }) => presence === "present");
      for (const { n } of having) supporting.add(n);
      if (having.length) return "present";
      // On a page cited elsewhere in the sentence: the citations may only be in the wrong order.
      return seen.some(({ presence }) => presence !== "absent") ? "unsure" : "absent";
    });
    if (presences.includes("absent")) for (const n of own) statuses.set(n, "notFound");
    else if (!presences.includes("unsure")) for (const n of supporting) if (!statuses.has(n)) statuses.set(n, "found");
  });
  return statuses;
}
