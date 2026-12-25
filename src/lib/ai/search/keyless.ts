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

type Line = { text: string; row: boolean };

/** The readable lines of a web page, in order: headings, paragraphs, list items and table rows (cells joined by " | "). Menus, scripts and footers are dropped. */
function linesOf(html: string): Line[] {
  const $ = cheerio.load(html);
  $("script,style,noscript,nav,footer,header,aside,form,iframe,svg,[role=navigation],[aria-hidden=true]").remove();
  const root = $("main").length ? $("main").first() : $("article").length ? $("article").first() : $("body");
  const lines: Line[] = [];
  const seen = new Set<string>();
  root.find("h1,h2,h3,h4,p,li,tr").each((_, element) => {
    const row = $(element).is("tr");
    // A list item or paragraph that holds a table or list is skipped: its own rows and items are read instead.
    if (!row && $(element).find("tr,li,p").length) return;
    const text = clean(row ? $(element).find("th,td").map((__, cell) => clean($(cell).text())).get().filter(Boolean).join(" | ") : $(element).text());
    if (text.length < 3 || seen.has(text)) return;
    seen.add(text);
    lines.push({ text, row });
  });
  return lines;
}

/** A page's title and its text from the top, up to `budget` characters. */
export function pageText(html: string, budget: number): { title: string; text: string } {
  const $ = cheerio.load(html);
  const text = linesOf(html).map((line) => line.text).join("\n") || clean($("body").text());
  return { title: clean($("title").first().text()), text: cutText(text, budget) };
}

/**
 * The lines of a web page that are most likely to answer the query, in page order, scored by words shared with the query plus a point for a date or time and one for a
 * table row. Returns "" if the page has no text.
 */
export function excerptOf(html: string, query: string, budget = PAGE_CHARS): string {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !FILLER.has(w));

  const lines = linesOf(html).map(({ text: whole, row }) => {
    const text = cutText(whole, 400);
    const lower = text.toLowerCase();
    return { text, score: words.filter((w) => lower.includes(w)).length * 2 + (DATE_WORDS.test(text) ? 1 : 0) + (row ? 1 : 0) };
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
  const hits = toHits(merged);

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
