// What every search source returns, however it is asked.
import { cutText } from "@/lib/cutText";

/** Where a hit came from: news is dated headlines, wiki is background that can be out of date, web is any other page. */
export type SearchHit = {
  kind: "web" | "news" | "wiki";
  title: string;
  url: string;
  /** The page's host name. */
  site: string;
  /** The day it was published, such as "03 Nov 2026". */
  date?: string;
  /** Exactly the lines of the page the model is given (untrusted text). "" when only the title was found. */
  excerpt: string;
};

export type RawHit = Omit<SearchHit, "site">;

export const MAX_HITS = 8;
const MAX_TITLE_CHARS = 200;

export const clean = (text: string) => text.replace(/\s+/g, " ").trim();
/** Tidies text of several lines, keeping the lines. */
export const cleanLines = (text: string) => text.split("\n").map(clean).filter(Boolean).join("\n");

/** The day of a date as a source writes it (ISO or as in e-mail headers); undefined if it is not one. */
export function dayOf(date: unknown): string | undefined {
  const at = new Date(typeof date === "string" && date ? date : NaN);
  return Number.isNaN(at.getTime()) ? undefined : at.toUTCString().slice(5, 16);
}

/** The same for every address of one page: http or https, with or without `www.`, a trailing slash, an anchor or tracking parameters. */
export function pageKey(address: string): string {
  if (!URL.canParse(address)) return address;
  const url = new URL(address);
  const params = [...url.searchParams].filter(([name]) => !/^(utm_\w+|gclid|fbclid|msclkid|igshid|mc_[ce]id)$/i.test(name)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const route = /^#[!/]/.test(url.hash) ? url.hash : ""; // some apps keep the page in the anchor
  return `${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}?${new URLSearchParams(params)}${route}`;
}

/** Checks what a source returned: web addresses only, each page once, no more than the limit. */
export function toHits(raw: RawHit[]): SearchHit[] {
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  for (const { kind, title, url, date, excerpt } of raw) {
    if (hits.length >= MAX_HITS) break;
    if (!title || !/^https?:\/\//i.test(url) || !URL.canParse(url) || seen.has(pageKey(url))) continue;
    seen.add(pageKey(url));
    hits.push({ kind, title: cutText(title, MAX_TITLE_CHARS), url, site: new URL(url).hostname, ...(date ? { date } : {}), excerpt });
  }
  return hits;
}

/** A hit's name as the model reads it, such as "Tide tables (tides.example, 03 Nov 2026)". */
export const hitName = ({ title, site, date }: Pick<SearchHit, "title" | "site" | "date">) => `${title} (${[site, date].filter(Boolean).join(", ")})`;
