---
type: Capability
title: Web search
description: Live search that asks Exa, then Tavily (both optional, with a key), then DuckDuckGo, Bing, Google News and Wikipedia at once without a key, with Gemini's Google Search grounding as the last fallback, and returns the pages with the lines read from each.
resource: ../../src/lib/ai/search/index.ts
tags: [search, exa, tavily, duckduckgo, bing, google-news, wikipedia, grounding, gemini]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T16:10:56Z }
sources:
  - id: gemini-pricing
    resource: https://ai.google.dev/gemini-api/docs/pricing
    title: Gemini API pricing (grounding availability per tier)
  - id: exa
    resource: https://exa.ai/docs/reference/search
    title: Exa search API (read 2026-12-25)
  - id: tavily
    resource: https://docs.tavily.com/documentation/api-reference/endpoint/search
    title: Tavily search API (read 2026-12-25)
---

# How it works

Sources are tried in this order, and the first that finds something answers:

| Order | Source | Needs | Code |
|---|---|---|---|
| 1 | Exa | `EXA_API_KEY` | `src/lib/ai/search/exa.ts` |
| 2 | Tavily | `TAVILY_API_KEY` | `src/lib/ai/search/tavily.ts` |
| 3 | DuckDuckGo, Bing, Google News and Wikipedia together | nothing | `src/lib/ai/search/keyless.ts` |
| 4 | Gemini's Google Search grounding | a paid Gemini key | `src/lib/ai/webSearch.ts` |

Both keys are optional: **Luno searches without them**. They give better text than the free pages and are the answer to hosts that block those.

* `search(query, { signal })` in `src/lib/ai/search/index.ts` covers 1 to 3 and returns `SearchHit[]`, or `null` when nothing was found. A `SearchHit` is `{ kind, title, url, site, date?, excerpt }`: `kind` is `web`, `news` or `wiki`, `date` is a day such as `03 Nov 2026`, and `excerpt` is **exactly the lines the model reads**, so the [citation check](/ai/citations.md) looks at the same text.
* `webSearch(query, signal)` in `src/lib/ai/webSearch.ts` is what the tools call. It turns the hits into one text (`summaryOf`), adds Gemini as the last fallback, and returns `{ summary, sources, hits }`. `hits` is empty when Gemini answered, because its text belongs to no single page. The `web_search` tool of a [run](/data/run.md) stores the hits as its sources.

An optional `signal` cancels all requests; the search then rejects instead of trying the next source.

# Exa and Tavily

One `POST` to `https://api.exa.ai/search` or `https://api.tavily.com/search`, with the key in the `Authorization` header only.[^exa][^tavily] Shared rules are in `src/lib/ai/search/provider.ts`: 5 seconds in total, at most 2 MB, no redirects, five results, at most 1,200 characters of text each (about as much in all as the free sources give). Exa is asked for `highlights` and Tavily for its `content`, both the parts of a page that fit the question, so no page is opened afterwards. Nothing in an answer is trusted: only `http` and `https` addresses are kept, and text is tidied and cut.

* A source without a key is skipped.
* **Out of credit** (Exa `402`, Tavily `432` or `433`) is remembered for an hour for that key, in the memory of the process, and the source is skipped meanwhile.
* Any other failure, and an empty answer, moves on to the next source at once and is not remembered.
* `pageKey` treats `http` and `https`, `www.`, a trailing slash, an anchor and tracking parameters as the same page, so a page appears once.

According to their pages, Exa's starter plan has $10 of credit a month (about 1,400 searches) and may ask for a card to verify the account, and Tavily's free plan has 1,000 credits a month without a card; one search costs one credit. Neither has been tried with a real key: the shapes come from the documentation and are tested against a local server.

# The free sources

`searchKeyless` asks four free sources **at the same time** (at most 6 seconds each, in total and not only in silence) and merges what they return. Asking several at once is what keeps search working when a host blocks one of them: the production logs showed DuckDuckGo answering HTTP 4xx to every request from Vercel, while the others still answered.

| Source | Request | Gives |
|--------|---------|-------|
| DuckDuckGo (`ddgHits`) | `GET html.duckduckgo.com/html/?q=` parsed with `cheerio` (ads skipped, redirect links resolved) | `[web]` pages with snippets. Blocked from hosting addresses |
| Bing (`bingHits`) | `GET bing.com/search?format=rss&q=` | `[web]` pages with snippets and a publish date |
| Google News (`newsHits`) | `GET news.google.com/rss/search?q=` | `[news]` dated headlines (the title ends with the publisher) |
| Wikipedia (`wikiHits`) | `GET en.wikipedia.org/w/api.php` with `generator=search` and the intro extract, identifying itself as Luno as Wikimedia asks | `[wiki]` background on the topic |

Each source's hits are filtered by `matchesQuery` (kept only if the title or snippet shares a word with the query, ignoring filler such as "now" and "today", because Bing sometimes returns unrelated pages), cut to the best three, and interleaved round-robin (so no one source fills the list) into at most eight results, de-duplicated by URL. `mostRelevantFirst` puts those that share the most words with the query first, so the pages opened are about the question and not about one word of it. The summary the model reads tags every line `[web]`, `[news]` or `[wiki]` and says what the tags mean: news items are dated headlines, wiki items are encyclopedia background that can be out of date for current events. The user sees the same results as the source list.

# Reading the top pages

Snippets rarely hold specifics: asked for "the list of upcoming Indian cricket team matches", the model had only links to schedule pages and answered that it could not give dates. So after merging, `searchKeyless` opens the best two `[web]` results, one per site (`readPage`, through the shared `fetchPublicPage` helper in `src/lib/ai/openPage.ts`; 5 second timeout, at most 1.5 MB, HTML only, three redirects) and `excerptOf` keeps the lines most likely to answer the query: every block of text on its own line (paragraphs, `div`s, lists, definition lists, lines of code) and every table row as one line (cells joined with ` | `), after dropping menus, scripts, form controls and footers. `linesOf` reads them, for `open_page` too. It parses a page up to its 50,000th tag. Lines are scored by words shared with the query, plus a point for a date or time and one for a table row, and the best are kept in page order up to 2,200 characters per page. The text is added to the hit's `excerpt`, and the summary shows it under a line that marks it as untrusted data to use for dates and numbers. Results that are news redirects, Wikipedia, social or video sites, or documents (`canRead`) are not opened. `fetchPublicPage` opens public `http` and `https` addresses only (`isPublicAddress`), directly and not through a proxy. A page that cannot be read (blocked, not HTML) is skipped and the results stay as they were.

After this the same question produced a series-by-series list taken from the page text. Reading pages adds one to two fetches per search and roughly 600 tokens per page to every later turn, which matters on the fast providers' free input-token limits.

Measured on 2026-11-03 from the development machine: four real queries returned 7 to 8 mixed results in 0.7 to 1.1 seconds.

For the time and weather in a place, search is not used: the model has a separate [place_conditions tool](/ai/place-conditions.md).

# Why Gemini grounding is only the fallback

Checked against a real free-tier key on 2026-11-03: `gemini-2.5-flash` and `gemini-2.5-flash-lite` both answer `404` ("no longer available to new users") and every Gemini 3.x model answers `429` ("exceeded your current quota") for requests with the `google_search` tool.[^gemini-pricing] The chat on `gemini-2.5-flash-lite` that used to work is gone for new keys, so a free key has no working Google grounding. A paid key still can use it, hence the fallback. See the [decision](/decisions/gemini-model-and-search.md) and [limits and quotas](/operations/limits-and-quotas.md).

# Risks

* Quality, not availability, is the main risk: these are unranked snippets, so results can conflict (a query about a current role returned both an old and a new office-holder). The system prompt tells the model never to state a current fact that the results or a tool do not say, and to say so when it cannot find it.
* Neither free page is an API, so each can change its markup, rate-limit, or block requests from shared hosting addresses, and no key can fix that. Everything here was tested from a home connection. Vercel's logs confirmed that DuckDuckGo is blocked there (`DuckDuckGo search failed: ERR_BAD_REQUEST`); Bing answered but with weak results; Google News and Wikipedia have not been seen from Vercel yet. A failing source logs `<name> search failed:` with the error's name, code and HTTP status, and each search logs its result count and duration. The dependable options are an Exa or Tavily key, or a paid Gemini key for grounding.
* DuckDuckGo's HTML page is not an API. It can change its markup, rate-limit or show a bot challenge, which is more likely from shared datacentre addresses (such as a hosting platform) than from a home connection. An earlier check in this project saw a bot challenge (HTTP 202, no results) for scripted requests, while on 2026-11-03 a request from the development machine returned ten results. If search fails after deploying, set `TAVILY_API_KEY` or `EXA_API_KEY`.
* Snippets carry no dates, so questions that need the exact latest number depend on what the model reads in the titles and snippets, and may be wrong or conflicting (the live test above showed the model flagging two different Node.js versions).

[^gemini-pricing]: Gemini API pricing page: grounding is "Not available" on the free tier of Gemini 3.x models. The 404 and 429 answers above were observed live.
[^exa]: Exa search reference; prices and the card on https://exa.ai/docs/admin/billing and https://exa.ai/docs/admin/pricing.
[^tavily]: Tavily search reference; credits on https://docs.tavily.com/documentation/api-credits.
