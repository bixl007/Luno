// The tools a model may call while it answers, as the engine runs them.
import type { Db, RunRow, Tool, ToolCall, ToolOutput } from "@/lib/engine/types";
import { placeConditions } from "./conditions";
import { isPlaceNowQuestion, needsFreshData } from "./needsSearch";
import { webSearch } from "./webSearch";

/** Of the calls a model makes at once only this many run: all users share the search quota. */
export const MAX_CALLS_PER_ROUND = 2;

export const TOOL_DECLARATIONS = [
  {
    name: "web_search",
    description:
      "Search the web for current or recent information: news, prices, scores, software versions, releases, events, or any fact that may have changed after your training data. Returns a summary of what current sources say. Do not use it for the time or weather in a place: use place_conditions.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "A specific, self-contained search query. Include the year or other qualifiers when recency matters.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "place_conditions",
    description:
      "Get the exact current local time and the current weather (temperature, conditions, humidity, wind) for a city or town, from live data. Use it for any question about the time or weather in a place.",
    parameters: {
      type: "object",
      properties: {
        place: {
          type: "string",
          description: "A city or town, optionally followed by a country, for example \"Bengaluru, India\" or \"Paris\".",
        },
      },
      required: ["place"],
    },
  },
];

const failed = (error: string): ToolOutput => ({ result: { error }, failed: true });

/** A lookup with one text argument. It does nothing in a private chat, whose words may only reach the model. */
function lookup(argument: string, label: (input: string) => string, find: (input: string, signal: AbortSignal) => Promise<ToolOutput>): Tool {
  const inputOf = (args: Record<string, unknown>) => {
    const value = args[argument];
    return typeof value === "string" ? value.trim() : "";
  };
  return {
    effect: "read",
    label: (args) => label(inputOf(args)),
    run: async (args, { run, signal }) => {
      const input = inputOf(args);
      if (!input) return failed("Invalid tool call.");
      if (run.input.isPrivate) return failed("Not available in a private chat.");
      const output = await find(input, signal);
      signal.throwIfAborted();
      return output;
    },
  };
}

export const tools: Record<string, Tool> = {
  web_search: lookup("query", () => "Searching the web", async (query, signal) => {
    const found = await webSearch(query, signal);
    if (!found) return failed("Web search is currently unavailable. Answer from your own knowledge and say it may be out of date.");
    return { result: { query, summary: found.summary, sources: found.sources.map((s) => s.title) }, sources: found.hits.length ? found.hits : found.sources };
  }),
  place_conditions: lookup("place", (place) => `Checking the time and weather in ${place.slice(0, 60) || "a place"}`, async (place, signal) => {
    const conditions = await placeConditions(place, undefined, signal);
    if (!conditions) return failed("Could not find that place or its weather. Say so plainly, and do not guess the numbers.");
    return { result: conditions, sources: [{ title: "Open-Meteo weather and local time", url: "https://open-meteo.com/" }] };
  }),
};

/**
 * Questions that are clearly about fresh facts are searched before the model sees them. Time and weather are left to
 * place_conditions: searching the raw question returns unrelated pages.
 */
export const createOpening = ({ db }: { db: Db }) => async (run: RunRow): Promise<ToolCall[]> => {
  if (run.input.isPrivate) return [];
  const [question] = await db.query<{ content: string }>(`SELECT content FROM "Message" WHERE id = $1::int AND "chatId" = $2::int`, [run.questionId, run.chatId]);
  const query = question?.content.trim() ?? "";
  return needsFreshData(query) && !isPlaceNowQuestion(query) ? [{ id: "opening", name: "web_search", args: { query } }] : [];
};
