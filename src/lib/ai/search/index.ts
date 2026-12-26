// Web search: Exa, then Tavily, then the sources that need no key. The first that finds something answers.
import { errorSummary } from "@/lib/errorSummary";
import { exa } from "./exa";
import type { SearchHit } from "./hit";
import { searchKeyless } from "./keyless";
import { tavily } from "./tavily";

export type { SearchHit } from "./hit";

const PROVIDERS = [exa, tavily];
const OUT_OF_CREDIT_MS = 60 * 60_000;
/** Keys without credit, and until when they are left alone. In memory per process, like the models' health: it only saves time. */
const outOfCredit = new Map<string, number>();

/**
 * Searches the web and returns the pages found with the lines read from each, or null when no source found anything.
 * Every request has a total time limit. Rejects only when `signal` cancels it.
 */
export async function search(query: string, { signal }: { signal?: AbortSignal } = {}): Promise<SearchHit[] | null> {
  const startedAt = Date.now();
  const found = (hits: SearchHit[], name: string) => {
    console.log(`🔎 Web search: ${hits.length} results in ${Date.now() - startedAt} ms (${name})`);
    return hits.length ? hits : null;
  };

  for (const provider of PROVIDERS) {
    const key = process.env[provider.keyName]?.trim();
    if (!key || (outOfCredit.get(key) ?? 0) > Date.now()) continue;
    try {
      const hits = await provider.search(query, key, signal);
      if (hits.length) return found(hits, provider.name);
    } catch (error) {
      signal?.throwIfAborted();
      console.warn(`${provider.name} search failed:`, errorSummary(error));
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status && provider.outOfCredit.includes(status)) outOfCredit.set(key, Date.now() + OUT_OF_CREDIT_MS);
    }
  }
  return found(await searchKeyless(query, signal), "keyless");
}
