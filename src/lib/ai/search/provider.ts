// What the search services that need a key have in common.
import axios from "axios";
import { cutText } from "@/lib/cutText";
import { within } from "../timeLimit";
import { clean, cleanLines, dayOf, toHits, type SearchHit } from "./hit";

export type Provider = {
  name: string;
  keyName: "EXA_API_KEY" | "TAVILY_API_KEY";
  /** The HTTP statuses that mean the key has no credit left. */
  outOfCredit: number[];
  search(query: string, key: string, signal?: AbortSignal): Promise<SearchHit[]>;
};

const TIMEOUT_MS = 5000;
const MAX_BYTES = 2_000_000;
/** About as much text in all as the keyless sources give: every result is sent again with each later turn. */
export const MAX_RESULTS = 5;
export const EXCERPT_CHARS = 1200;

/** Asks a service and returns its `results`. The key travels in a header that a redirect could not carry elsewhere: none is followed. */
export async function askProvider(url: string, key: string, body: object, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const { data } = await axios.post(url, body, {
    headers: { Authorization: `Bearer ${key}` },
    signal: within(TIMEOUT_MS, signal),
    maxContentLength: MAX_BYTES,
    maxRedirects: 0,
  });
  return Array.isArray(data?.results) ? data.results.filter((result: unknown) => result && typeof result === "object") : [];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Turns a service's results into hits; nothing in them is taken for granted. */
export const readResults = (results: { title: unknown; url: unknown; date: unknown; excerpt: string }[]): SearchHit[] =>
  toHits(
    results.map(({ title, url, date, excerpt }) => {
      const address = text(url);
      return {
        kind: "web",
        title: clean(text(title)) || (URL.canParse(address) ? new URL(address).hostname : ""),
        url: address,
        date: dayOf(date),
        excerpt: cutText(cleanLines(excerpt), EXCERPT_CHARS),
      };
    })
  );
