// Exa: https://exa.ai/docs/reference/search (read 2026-12-25). Up to 10 results cost the same as one.
import { askProvider, EXCERPT_CHARS, MAX_RESULTS, readResults, type Provider } from "./provider";

export const exa: Provider = {
  name: "Exa",
  keyName: "EXA_API_KEY",
  outOfCredit: [402],
  search: async (query, key, signal) => {
    const results = await askProvider("https://api.exa.ai/search", key, { query, numResults: MAX_RESULTS, contents: { highlights: { maxCharacters: EXCERPT_CHARS } } }, signal);
    return readResults(
      results.map(({ title, url, publishedDate, highlights }) => ({
        title,
        url,
        date: publishedDate,
        excerpt: Array.isArray(highlights) ? highlights.filter((line) => typeof line === "string").join("\n") : "",
      }))
    );
  },
};
