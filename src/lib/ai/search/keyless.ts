import axios from "axios";
import * as cheerio from "cheerio";
import { cutText } from "@/lib/cutText";
import { errorSummary } from "@/lib/errorSummary";
import { canOpen, fetchPublicPage } from "../openPage";
import { within } from "../timeLimit";
import { clean, dayOf, toHits, type RawHit, type SearchHit } from "./hit";

// Four free sources are asked at once (DuckDuckGo's results page, Bing's RSS feed, Google News' RSS feed and the Wikipedia
// API) and what they return is merged. Hosting platforms block some of these (DuckDuckGo answers 4xx to Vercel), so asking
// several at once is what keeps search working.
const DDG_URL = "https://html.duckduckgo.com/html/";
const BING_URL = "https://www.bing.com/search";
const NEWS_URL = "https://news.google.com/rss/search";
const WIKI_URL = "https://en.wikipedia.org/w/api.php";
const FETCH_TIMEOUT_MS = 6000;
const PER_SOURCE = 3;
// Short snippets keep the model's input small: every search result is re-sent with each later turn.
const MAX_SNIPPET_CHARS = 220;
// Snippets rarely hold the specifics (the dates in a fixture list), so the best two web results are opened and the
// relevant lines of their text are added. Kept short, because it is re-sent with every later turn.
const PAGE_TIMEOUT_MS = 5000;
const MAX_PAGES = 2;
const PAGE_CHARS = 2200;
export const MAX_PAGE_BYTES = 1_500_000;
// Pages that are logins, video or social feeds have no readable text, and Wikipedia is already covered by its API.
const UNREADABLE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|facebook\.com|instagram\.com|x\.com|twitter\.com|tiktok\.com|pinterest\.com|linkedin\.com|wikipedia\.org|news\.google\.com)$/;

export const BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  "Accept-Language": "en-US,en;q=0.9",
};
// Wikimedia asks API clients to identify themselves.
const WIKI_HEADERS = { "User-Agent": "Luno/1.0 (https://luno.xyrix.fun; chat assistant)", "Accept-Language": "en" };

const FILLER = new Set(["the", "and", "for", "what", "how", "who", "when", "where", "which", "are", "was", "now", "right", "today", "current", "currently", "latest", "about", "with", "from", "this", "that", "please"]);

/**
 * Some sources return unrelated popular pages for some queries (Bing did for queries containing "now"), so a hit is
 * kept only if its title or snippet shares a word with the query.
 */
export function matchesQuery(query: string, hit: RawHit): boolean {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !FILLER.has(w));
  if (words.length === 0) return true;
  const text = `${hit.title} ${hit.excerpt}`.toLowerCase();
  return words.some((w) => text.includes(w));
}

/** The hits that share more words with the query first, so that those pages are opened: not one about India for a question about a cricket match there. A year alone says nothing. */
export function mostRelevantFirst<T extends RawHit>(query: string, hits: T[]): T[] {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu))].filter((w) => !FILLER.has(w) && !/^\d+$/.test(w));
  const shared = new Map(hits.map((hit) => [hit, words.filter((w) => `${hit.title} ${hit.excerpt}`.toLowerCase().includes(w)).length]));
  return hits.toSorted((a, b) => shared.get(b)! - shared.get(a)!);
}

const snippet = (text: string) => cutText(clean(text), MAX_SNIPPET_CHARS);

/** Bing's RSS feed: title, link, snippet and publish date per item. */
export function bingHits(xml: string): RawHit[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  return $("item")
    .map((_, item): RawHit => ({
      kind: "web",
      title: clean($(item).find("title").first().text()),
      url: clean($(item).find("link").first().text()),
      excerpt: snippet($(item).find("description").first().text()),
      date: dayOf($(item).find("pubDate").first().text()),
    }))
    .get();
}

/** Google News' RSS feed: dated headlines (the title ends with the publisher's name). */
export function newsHits(xml: string): RawHit[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  return $("item")
    .map((_, item): RawHit => ({
      kind: "news",
      title: clean($(item).find("title").first().text()),
      url: clean($(item).find("link").first().text()),
      excerpt: "", // the feed's description is only a link to the same headline
      date: dayOf($(item).find("pubDate").first().text()),
    }))
    .get();
}

/** The Wikipedia API's search results with the first paragraph of each article, in relevance order. */
export function wikiHits(data: any): RawHit[] {
  const pages: any[] = Object.values(data?.query?.pages ?? {});
  return pages
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((page): RawHit => ({
      kind: "wiki",
      title: clean(String(page.title ?? "")),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(page.title ?? "").replace(/ /g, "_"))}`,
      excerpt: snippet(String(page.extract ?? "")),
    }));
}

/** The link DuckDuckGo shows is a redirect (`/l/?uddg=<real url>`); returns the real address, or null if there is none. */
function realUrl(href: string): string | null {
  try {
    const link = new URL(href, "https://duckduckgo.com");
    const target = link.searchParams.get("uddg") ?? link.href;
    return /^https?:\/\//.test(target) && !new URL(target).hostname.endsWith("duckduckgo.com") ? target : null;
  } catch {
    return null;
  }
}

/** DuckDuckGo's HTML results page; nothing if it holds no results (for example a bot check). */
export function ddgHits(html: string): RawHit[] {
  const $ = cheerio.load(html);
  return $(".result:not(.result--ad)")
    .map((_, element): RawHit => {
      const link = $(element).find("a.result__a").first();
      return { kind: "web", title: clean(link.text()), url: realUrl(link.attr("href") ?? "") ?? "", excerpt: snippet($(element).find(".result__snippet").first().text()) };
    })
    .get();
}

const DATE_WORDS = /\b(20\d\d|\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\d{1,2}:\d{2})/i;

type PageNode = Extract<Parameters<typeof cheerio.load>[0], { type: unknown }>;
type Line = { text: string; kind: "text" | "code" | "cell" | "row" };

const JUNK = new Set("title,script,style,noscript,template,nav,footer,header,aside,iframe,svg,button,select,textarea".split(","));
const BLOCKS = new Set(
  "p,div,section,article,main,h1,h2,h3,h4,h5,h6,ul,ol,li,dl,dt,dd,table,caption,tr,td,th,pre,blockquote,figure,figcaption,details,summary,address,form,fieldset,legend,br,hr".split(",")
);
const MAX_LINE_CHARS = 400;
// Far more than 8,000 characters of text ever need.
const MAX_TAGS = 50_000;

const tagOf = (node: PageNode) => ("name" in node ? node.name : "");
const isJunk = (node: PageNode) => JUNK.has(tagOf(node)) || ("attribs" in node && (node.attribs.role === "navigation" || node.attribs["aria-hidden"] === "true"));

/** The first element of that name. */
function firstOf(node: PageNode, name: string): PageNode | undefined {
  if (tagOf(node) === name) return node;
  if (!("children" in node) || isJunk(node)) return;
  for (const child of node.children) {
    const found = firstOf(child, name);
    if (found) return found;
  }
}

/** A page's title and its readable lines, in order. Table rows are one line (cells joined by " | "). Menus, scripts, form controls and footers are dropped. */
function linesOf(html: string): { title: string; lines: Line[] } {
  // htmlparser2, the faster of cheerio's two parsers.
  const $ = cheerio.load(html.split("<", MAX_TAGS).join("<"), { xml: { xmlMode: false } });
  const lines: Line[] = [];
  let open = "";
  const close = (kind: Line["kind"] = "text") => {
    const text = clean(open);
    if (text) lines.push({ text, kind });
    open = "";
  };
  /** Makes one line of those after `from`. */
  const join = (from: number, separator: string, kind: Line["kind"]) => {
    const text = lines.splice(from).map((line) => line.text).join(separator);
    lines.push({ text, kind });
  };

  const read = (node: PageNode, inCode: boolean) => {
    if (node.type === "text") {
      const [first, ...rest] = inCode ? node.data.split("\n") : [node.data];
      open += first;
      for (const line of rest) {
        close("code");
        open = line;
      }
    }
    if (!("children" in node) || isJunk(node)) return;
    const name = tagOf(node);
    if (BLOCKS.has(name)) close(inCode ? "code" : "text");
    const from = lines.length;
    for (const child of node.children) read(child, inCode || name === "pre");
    if (BLOCKS.has(name)) close(inCode || name === "pre" ? "code" : "text");
    if (lines.length === from) return;

    // A cell that holds code, another table or a long text lays out the page: it stays as lines, and so does its row.
    if (name === "td" || name === "th") {
      let chars = 0;
      for (let i = from; i < lines.length; i++) if (lines[i].kind !== "text" || (chars += lines[i].text.length) > MAX_LINE_CHARS) return;
      join(from, " ", "cell");
    } else if (name === "tr") {
      for (let i = from; i < lines.length; i++) if (lines[i].kind !== "cell") return;
      join(from, " | ", "row");
    }
  };
  const page = $.root()[0];
  for (const part of [firstOf(page, "main"), firstOf(page, "article"), page]) {
    if (part) read(part, false);
    close();
    if (lines.length) break;
  }

  // Short lines and code repeat with a meaning: "10" can be the value of two different things.
  const seen = new Set<string>();
  const isNew = ({ text, kind }: Line) => kind === "code" || text.length < 20 || (!seen.has(text) && seen.add(text));
  return { title: clean($(firstOf(page, "title")).text()), lines: lines.filter(isNew) };
}

/** A page's title and its text from the top, up to `budget` characters. The text is "" if the page has none, as when a script would draw it. */
export function pageText(html: string, budget: number): { title: string; text: string } {
  const { title, lines } = linesOf(html);
  return { title, text: cutText(lines.map((line) => line.text).join("\n"), budget) };
}

/**
 * The lines of a web page that are most likely to answer the query, in page order, scored by words shared with the query plus a point for a date or time and one for a
 * table row. Returns "" if the page has no text.
 */
export function excerptOf(html: string, query: string, budget = PAGE_CHARS): string {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !FILLER.has(w));

  const lines = linesOf(html).lines.map(({ text: whole, kind }) => {
    const text = cutText(whole, MAX_LINE_CHARS);
    const lower = text.toLowerCase();
    return { text, score: words.filter((w) => lower.includes(w)).length * 2 + (DATE_WORDS.test(text) ? 1 : 0) + (kind === "row" ? 1 : 0) };
  });

  const picked = new Set<number>();
  let used = 0;
  const ranked = lines.map((line, index) => ({ ...line, index })).filter((l) => l.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  for (const line of ranked.length ? ranked : lines.map((l, index) => ({ ...l, index }))) {
    if (used + line.text.length + 1 > budget) continue;
    picked.add(line.index);
    used += line.text.length + 1;
  }
  return lines.filter((_, index) => picked.has(index)).map((l) => l.text).join("\n");
}

/** Whether a result is worth opening: a public site that serves readable HTML, not a feed or a document. */
const canRead = (url: URL) =>
  canOpen(url) && !UNREADABLE_HOSTS.test(url.hostname) && !/\.(pdf|docx?|xlsx?|zip)$/i.test(url.pathname);

/** Opens a result page and returns its relevant text, or "" if it cannot be read (blocked, not HTML, too large). */
async function readPage(hit: SearchHit, query: string, signal?: AbortSignal): Promise<string> {
  try {
    if (!canRead(new URL(hit.url))) return "";
    const { data, headers } = await fetchPublicPage(hit.url, {
      headers: BROWSER_HEADERS,
      signal: within(PAGE_TIMEOUT_MS, signal),
      maxContentLength: MAX_PAGE_BYTES,
      maxRedirects: 3,
    });
    if (typeof data !== "string" || (headers?.["content-type"] && !/html/i.test(String(headers["content-type"])))) return "";
    return excerptOf(data, query);
  } catch {
    return "";
  }
}

/** Runs one source; any failure (blocked, timed out, changed markup) is logged and counts as no results. */
async function attempt(name: string, run: () => Promise<RawHit[]>): Promise<RawHit[]> {
  try {
    return await run();
  } catch (error) {
    // A block shows as status 403 or 429.
    console.warn(`${name} search failed:`, errorSummary(error));
    return [];
  }
}

const fetchPage = async (url: string, params: Record<string, string | number>, headers: Record<string, string>, signal?: AbortSignal) =>
  (await axios.get(url, { params, headers, signal: within(FETCH_TIMEOUT_MS, signal), responseType: url === WIKI_URL ? "json" : "text" })).data;

/**
 * Asks the free sources together, interleaves the best few of each (so one blocked source costs nothing), then opens the
 * best web results and adds the relevant lines of their text. Rejects only when `signal` cancels it.
 */
export async function searchKeyless(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const lists = await Promise.all([
    attempt("DuckDuckGo", async () => ddgHits(await fetchPage(DDG_URL, { q: query }, BROWSER_HEADERS, signal))),
    attempt("Bing", async () => bingHits(await fetchPage(BING_URL, { format: "rss", q: query }, BROWSER_HEADERS, signal))),
    attempt("Google News", async () => newsHits(await fetchPage(NEWS_URL, { q: query, hl: "en-US", gl: "US", ceid: "US:en" }, BROWSER_HEADERS, signal))),
    attempt("Wikipedia", async () =>
      wikiHits(await fetchPage(WIKI_URL, { action: "query", generator: "search", gsrsearch: query, gsrlimit: PER_SOURCE, prop: "extracts", exintro: 1, explaintext: 1, exchars: 300, format: "json", origin: "*" }, WIKI_HEADERS, signal))
    ),
  ]);
  signal?.throwIfAborted();

  // Round robin: the best few of each source, not all of one.
  const kept = lists.map((hits) => hits.filter((hit) => matchesQuery(query, hit)).slice(0, PER_SOURCE));
  const merged: RawHit[] = [];
  for (let i = 0; i < PER_SOURCE; i++) for (const hits of kept) if (hits[i]) merged.push(hits[i]);
  const hits = toHits(mostRelevantFirst(query, merged));

  const sites = new Set<string>();
  const pages = hits.filter((hit) => hit.kind === "web" && canRead(new URL(hit.url)) && !sites.has(hit.site) && sites.add(hit.site)).slice(0, MAX_PAGES);
  await Promise.all(
    pages.map(async (hit) => {
      hit.excerpt = [hit.excerpt, await readPage(hit, query, signal)].filter(Boolean).join("\n");
    })
  );
  signal?.throwIfAborted();
  return hits;
}
