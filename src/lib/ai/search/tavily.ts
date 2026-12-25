// Tavily: https://docs.tavily.com/documentation/api-reference/endpoint/search (read 2026-12-25). A basic search costs one credit.
import { askProvider, MAX_RESULTS, readResults, type Provider } from "./provider";

export const tavily: Provider = {
  name: "Tavily",
  keyName: "TAVILY_API_KEY",
  outOfCredit: [432, 433],
  search: async (query, key, signal) => {
    const results = await askProvider("https://api.tavily.com/search", key, { query, max_results: MAX_RESULTS, include_published_date: true }, signal);
    return readResults(results.map(({ title, url, published_date, content }) => ({ title, url, date: published_date, excerpt: typeof content === "string" ? content : "" })));
  },
};
