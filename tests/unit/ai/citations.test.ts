import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCitations, findCitations, numberSources, type NumberedSource } from "@/lib/ai/citations";
import type { StepRow, ToolOutput } from "@/lib/engine/types";
import { CITATION_CASES } from "../../helpers/citationCases";

const NOW = new Date("2026-12-25T10:00:00Z");
const source = (n: number, excerpt: string, more: Partial<NumberedSource> = {}): NumberedSource => ({ n, title: "A page", url: `https://site${"abcdefghij"[n]}.example/`, site: `site${"abcdefghij"[n]}.example`, excerpt, ...more });
/** What is said about the first source's claims in `text`: "found", "notFound" or "" for nothing. */
const verdict = (page: string, text: string) => checkCitations(text, [source(1, page)], NOW)[0].claims.map((claim) => claim.status).join();

const SCHEDULE = `India tour of New Zealand 2026-27
Date | Match | Venue
4 Nov 2026 | India vs New Zealand, 1st T20I | Auckland
Saturday 7 Nov 2026 | India vs New Zealand, 2nd T20I | Wellington
Tickets cost from $45 and the ground holds 34,500 people.`;
const MATCH = "India beat Australia by five wickets in the third one-day match on Sunday. Kohli made 104 not out from 98 balls, and Australia were all out for 287. The series stands at 2-1.";
const CENSUS = "The city had 1,498,532 residents at the 2021 census, up 12.4 per cent from 2011. It covers 630 square kilometres. About fifty districts were counted; the oldest dates from 1537.";
const RESULTS = "Acme Corp. reported revenue of $3,214 million for the third quarter, an increase of 8.6% year on year. Net income was $412.5m, or $1.32 per share. The company employs twenty-five thousand people in 14 countries.";
const TABLE = "Financial summary (in millions of dollars)\nYear | Revenue | Profit\nFY25 | 5,231 | 604\nFY24 | 4,870 | 551";
const INDIA = "राज्य की जनसंख्या १२,५०,००० है। योजना की लागत ₹1,00,000 करोड़ है। बैठक 25 दिसंबर 2026 को होगी।";
const RUPEES = "The scheme will cost Rs 1,00,000 crore and reach 2.5 lakh villages. It was launched on 15/08/2024.";
const RELEASE = "Node.js 26.1.0 was released on 2026-11-18. It updates V8 to 14.2 and drops support for macOS 12. Downloads grew by half since v24.";
const LAUNCH = "The phone launches tomorrow. It will cost €1.099 in Germany and weighs 187 g. The battery lasts two days. Published 2 hours ago.";
const FRENCH = "Le chiffre d'affaires atteint 1 250 000 euros, en hausse de 3,5 %. La réunion aura lieu le 14 juillet 2026. Cinquante salariés y travaillent.";
const JAPANESE = "人口は約1,250万人です。発表は2026年11月3日に行われました。";
const FLIGHT = "The flight takes 90 minutes and leaves at 19:30. Bags up to 23 kg are free; the festival runs December 22–26.";
const HISTORY = "The company was founded in 1996 in Pune. Its founder was born on March 3, 1961. It went public ten years later.";

/** Sentences that say what the page says. None may be marked as not found. */
const SUPPORTED: [page: string, sentence: string][] = [
  [SCHEDULE, "The first match is on 4 November 2026 in Auckland [1]."],
  [SCHEDULE, "- **Nov 7, 2026:** 2nd T20I, Wellington [1]"],
  [SCHEDULE, "The second game is on 2026-11-07 [1]."],
  [SCHEDULE, "| 04/11/2026 | 1st T20I | Auckland [1] |"],
  [SCHEDULE, "The 2026/27 tour starts on November 4th [1]."],
  [SCHEDULE, "The ground seats 34500 and tickets start at $45[1]."],
  [SCHEDULE, "About 35,000 people fit in the ground [1]."],
  [SCHEDULE, "There are 2 matches on the list [1]."],
  [MATCH, "India won by 5 wickets [1]."],
  [MATCH, "Kohli scored 104* off 98 balls. [1]"],
  [MATCH, "India lead the series 2–1 [1]."],
  [MATCH, "India won the 3rd ODI, on 20 December 2026, after bowling Australia out for 287 [1]."],
  [CENSUS, "The city has about 1.5 million residents [1]."],
  [CENSUS, "The population was 1498532 in 2021 [1]."],
  [CENSUS, "It has 1.5 million people, 12.4% more than in 2011 [1]."],
  [CENSUS, "Its population of 14,98,532 grew by 12.4 percent [1]."],
  [CENSUS, "It has roughly 50 districts [1]."],
  [CENSUS, "It covers 630 km² (243 square miles) [1]."],
  [CENSUS, "The population is around 1,500,000 [1]."],
  [CENSUS, "The growth was just over 12% [1]."],
  [CENSUS, "The oldest district is from the 1530s [1]."],
  [CENSUS, "Nearly 1.5M people live there [1]."],
  [RESULTS, "Revenue was $3.2 billion, up 8.6% [1]."],
  [RESULTS, "Revenue rose 8.6 % to US$3.214bn [1]."],
  [RESULTS, "Net income reached 412.5 million dollars ($1.32 a share) [1]."],
  [RESULTS, "It has 25,000 employees in 14 countries [1]."],
  [RESULTS, "In Q3, Acme earned $1.32 per share [1]."],
  [TABLE, "Revenue was $5.2 billion in FY2025 [1]."],
  [TABLE, "Profit rose from $551 million to $604 million in 2025 [1]."],
  [TABLE, "Revenue was 5,231 million dollars, against 4,870 million a year before [1]."],
  [INDIA, "The population is 1,250,000 [1]."],
  [INDIA, "राज्य की जनसंख्या 12.5 लाख है [1]।"],
  [INDIA, "The meeting is on 25 December 2026 [1]."],
  [INDIA, "बैठक २५ दिसंबर २०२६ को है [1]।"],
  [INDIA, "The plan costs ₹1 lakh crore [1]."],
  [RUPEES, "It costs ₹1 lakh crore and covers 250,000 villages [1]."],
  [RUPEES, "The ₹1,00,000 crore scheme began on 15 August 2024 [1]."],
  [RUPEES, "It costs Rs. 1 trillion [1]."],
  [RELEASE, "Node.js 26.1 came out on 18 November 2026 [1]."],
  [RELEASE, "Version 26.1.0 ships V8 14.2 [1]."],
  [RELEASE, "Downloads are up 50% since Node 24 [1]."],
  [RELEASE, "It was released on Nov. 18, 2026 [1]."],
  [LAUNCH, "The phone launches on 26 December 2026 for €1,099 [1]."],
  [LAUNCH, "It weighs 187g (6.6 oz) and lasts 48 hours [1]."],
  [LAUNCH, "As of 25 December 2026, the price is 1099 euros [1]."],
  [FRENCH, "Revenue reached €1.25 million, up 3.5% [1]."],
  [FRENCH, "Le chiffre d'affaires est de 1,25 million d'euros [1]."],
  [FRENCH, "The meeting is on July 14, 2026, and 50 people work there [1]."],
  [JAPANESE, "The population is about 12.5 million [1]."],
  [JAPANESE, "人口は1250万人で、11月3日に発表されました[1]。"],
  [JAPANESE, "It was announced on 3 November 2026 [1]."],
  [FLIGHT, "The flight lasts 1.5 hours and leaves at 7:30 PM [1]."],
  [FLIGHT, "The festival is from 22 to 26 December 2026 [1]."],
  [FLIGHT, "The festival is on December 24 [1]."],
  [FLIGHT, "You can take 23kg of luggage 24/7 [1]."],
  [HISTORY, "It was founded in 1996, 30 years ago [1]."],
  [HISTORY, "Its founder, born 3 March 1961, is 65 years old [1]."],
  [HISTORY, "Founded in 1996, it went public in the 2000s [1]."],
  [HISTORY, "All of it (100%) started in Pune [1]."],
];

/** Sentences with a figure or date the page does not have. */
const INVENTED: [page: string, sentence: string][] = [
  [SCHEDULE, "The first match is on 14 November 2026 [1]."],
  [SCHEDULE, "The tour starts on 4 October 2026 [1]."],
  [SCHEDULE, "The ground seats 52,000 [1]."],
  [SCHEDULE, "Tickets start at $60 [1]."],
  [MATCH, "Kohli made 134 [1]."],
  [MATCH, "Australia were bowled out for 212 in 2019 [1]."],
  [MATCH, "India lead the series and won it 4-0 [1]."],
  [CENSUS, "The city has 2.3 million residents [1]."],
  [CENSUS, "The population grew by 18% [1]."],
  [CENSUS, "About 45% of residents are under 30 [1]."],
  [CENSUS, "It was founded in 1612 [1]."],
  [RESULTS, "Revenue was $4.1 billion [1]."],
  [RESULTS, "Net income fell 23% [1]."],
  [RESULTS, "It has 31,000 employees [1]."],
  [TABLE, "Profit was $702 million in FY25 [1]."],
  [INDIA, "The meeting is on 28 December 2026 [1]."],
  [INDIA, "The population is 3,400,000 [1]."],
  [RUPEES, "It will reach 6 lakh villages [1]."],
  [RUPEES, "It was launched on 15 March 2024 [1]."],
  [RELEASE, "It was released on 2026-10-02 [1]."],
  [RELEASE, "Version 26.3.1 is the latest [1]."],
  [LAUNCH, "It costs €1,299 [1]."],
  [FRENCH, "Revenue was €4.7 million [1]."],
  [FRENCH, "The meeting is on 21 July 2026 [1]."],
  [JAPANESE, "The population is 38 million [1]."],
  [FLIGHT, "Bags up to 32 kg are free [1]."],
  [HISTORY, "It was founded in 1984 [1]."],
  [HISTORY, "Its founder was born on 9 May 1961 [1]."],
];

test("a sentence that says what the page says is never marked as not found", () => {
  assert.deepEqual(SUPPORTED.filter(([page, sentence]) => verdict(page, sentence).includes("notFound")).map(([, sentence]) => sentence), []);
});

test("nearly every plain figure or date from the page is found, however it is written", () => {
  const silent = SUPPORTED.filter(([page, sentence]) => verdict(page, sentence) !== "found").map(([, sentence]) => sentence);
  console.info(`supported: ${SUPPORTED.length}, said nothing: ${silent.length}`, silent);
  assert.ok(silent.length <= SUPPORTED.length / 3, silent.join("\n"));
});

test("an invented figure or date is marked as not found", () => {
  assert.deepEqual(INVENTED.filter(([page, sentence]) => verdict(page, sentence) !== "notFound").map(([, sentence]) => sentence), []);
});

test("on realistic pages no true sentence is marked, and nearly every invented one is", () => {
  const marked = (which: 1 | 2) => Object.values(CITATION_CASES).flatMap((entry) => entry[which].map((sentence) => ({ sentence, status: verdict(entry[0], sentence) })));

  assert.deepEqual(marked(1).filter(({ status }) => status.includes("notFound")), []);
  const missed = marked(2).filter(({ status }) => !status.includes("notFound"));
  assert.ok(missed.length <= 2, JSON.stringify(missed));
});

test("a sentence without a figure, or with one nobody can be sure about, says nothing", () => {
  for (const [page, sentence] of [
    [CENSUS, "The city is old [1]."],
    [CENSUS, "It has 3 rivers [1]."],
    [CENSUS, "The iPhone 17, the Airbus A320 and COVID-19 are not on this page [1]."],
    [CENSUS, "It has 2.3 million residents."],
    [CENSUS, "It has 2.3 million residents [7]."],
    [CENSUS, "The code is `x = 77` [1]."],
    [CENSUS, "See [the 88 rules](https://a.example/99) [1]."],
    ["", "It has 2.3 million residents [1]."],
    [LAUNCH, "The phone launches on 14 January 2027 [1]."],
  ]) assert.ok(["", "found"].includes(verdict(page, sentence)), `${sentence} -> ${verdict(page, sentence)}`);
  assert.equal(verdict(CENSUS, "It has 2.3 million residents."), "");
});

test("the date and title shown to the model count as read", () => {
  const news = source(1, "Read more.", { title: "Quake of magnitude 6.8 hits the coast", date: "03 Nov 2026" });
  assert.equal(checkCitations("A 6.8 quake struck on 3 November 2026 [1].", [news], NOW)[0].claims[0].status, "found");
  assert.equal(checkCitations("A 7.4 quake struck [1].", [news], NOW)[0].claims[0].status, "notFound");
});

const spans = (text: string, count = 5) => findCitations(text, Array.from({ length: count }, (_, i) => ({ n: i + 1 }))).map(({ start, end, ns }) => `${text.slice(start, end)}=${ns}`);

test("citations are found in every usual form", () => {
  assert.deepEqual(spans("A fact [1]. Another.[2] Both [1, 2] or [1][3], or [2-4], [1; 5]"), ["[1]=1", "[2]=2", "[1, 2]=1,2", "[1]=1", "[3]=3", "[2-4]=2,3,4", "[1; 5]=1,5"]);
  assert.deepEqual(spans("In 2026[1], 5%[2] and **bold** [3]\n| cell [4] |"), ["[1]=1", "[2]=2", "[3]=3", "[4]=4"]);
});

test("text that only looks like a citation is left alone", () => {
  for (const text of [
    "`a[2]`", "``x [1] ` y``", "```js\nconst x = list[1];\n[2]\n```", "~~~\n[1]\n~~~", "- item\n  ```\n  [1]\n  ```", "```\nunclosed [1]",
    "[2](https://a.example)", "![1](x.png)", "[1]: https://a.example", "[^1]", "note[^2]", "\\[1\\]", "$$ [1] $$", "https://a.example/x[1]",
    "[2026]", "[0]", "[6]", "[1, 9]", "[0, 1]", "[3-1]", "[ ] task", "[x] task", "[1.5]", "[]", "a[2] + b[1]", "[-1]",
  ]) assert.deepEqual(spans(text), [], text);
  assert.deepEqual(findCitations("[1]", []), []);
});

test("each figure belongs to the citation after it, and to the sentence it is in", () => {
  const pages = [source(1, "Revenue was 50 million and the staff is 300."), source(2, "Profit was 20 million."), source(3, "Nothing here but the and of.")];
  const claims = (text: string) => checkCitations(text, pages, NOW).map(({ n, claims }) => [n, claims.map((c) => c.status).join()]).filter(([, status]) => status).join(" ");

  assert.equal(claims("Revenue was 50 million [1] and profit 20 million [2]."), "1,found 2,found");
  assert.equal(claims("Revenue was 50 million [1] and profit 70 million [2]."), "1,found 2,notFound");
  assert.equal(claims("Profit was 20 million [1] and revenue 50 million [2]."), "", "both are on a page this sentence cites");
  assert.equal(claims("Revenue was 50 million and profit 20 million [1][2]."), "1,found 2,found");
  assert.equal(claims("Revenue was 50 million and profit 20 million [1, 2]."), "1,found 2,found");
  assert.equal(claims("Revenue was 50 million [1][3]."), "1,found", "nothing is said about the page without it");
  assert.equal(claims("Revenue was 99 million [1][3]."), "1,notFound 3,notFound");
  assert.equal(claims("Revenue was 50 million [1], and I would guess 80 million next year."), "1,found");
  assert.equal(claims("According to [1], revenue was 50 million."), "1,found");
  assert.equal(claims("Profit was 77 million. Revenue was 50 million [1]."), "1,found", "the sentence before has no citation");
  assert.equal(claims("Revenue was 50 million. [1] Profit was 77 million."), "1,found");
  assert.equal(claims("Costs were 77 million in the U.S. The revenue was 50 million [1]."), "1,found");
  assert.equal(claims("Costs were 77 million\nRevenue was 50 million [1]"), "1,found");
  assert.equal(claims("Costs were 77 million。Revenue was 50 million [1]"), "1,found");
  assert.equal(claims("The staff of Dr. Smith is approx. 300 [1]. It was 2.5 [2]."), "1,found 2,notFound");
});

test("a claim quotes the answer exactly, once for each sentence", () => {
  const text = "Intro.\n\n- **Revenue** was 50 million, e.g. in the U.S. market [1][1]. More [1].\n- Staff: 999 [1]";
  const [saved] = checkCitations(text, [source(1, "Revenue was 50 million of the")], NOW);

  assert.deepEqual(saved.claims, [
    { quote: "**Revenue** was 50 million, e.g. in the U.S. market [1][1].", status: "found" },
    { quote: "Staff: 999 [1]", status: "notFound" },
  ]);
  for (const { quote } of saved.claims) assert.ok(text.includes(quote));
});

test("every source is returned as it was, cited or not, and long or odd text is no problem", () => {
  const sources = [source(1, "of 50"), source(2, "", { date: "03 Nov 2026" })];
  assert.deepEqual(checkCitations("Hello.", sources, NOW), sources.map((s) => ({ ...s, claims: [] })));
  assert.deepEqual(checkCitations("", [], NOW), []);

  const startedAt = performance.now();
  for (const unit of ["[1]", "[", "`", "1,", "1 ", "9", "1-", "a. ", "**", "[1](", "December ", "one hundred ", "$$", "(1", "\n", "١", "😀", "12 May 2026 [1] "]) {
    checkCitations(unit.repeat(20_000 / unit.length), [source(1, unit.repeat(20_000 / unit.length))], NOW);
  }
  assert.ok(performance.now() - startedAt < 5000, `${performance.now() - startedAt} ms`);
});

const hit = (url: string, excerpt = "text", more = {}) => ({ kind: "web" as const, title: `T ${url}`, url, site: new URL(url).hostname, excerpt, ...more });
const step = (index: number, output: ToolOutput | null): StepRow => ({ index, kind: "tool", name: "web_search", input: {}, output });

test("sources are numbered in the order they first appear, and a page found twice keeps its number and both texts", () => {
  const steps: StepRow[] = [
    { index: 0, kind: "model", name: "model", input: {}, output: { text: "", toolCalls: [], model: "m" } },
    step(1, { result: {}, sources: [hit("https://a.example/x", "one", { date: "03 Nov 2026" }), hit("https://b.example/")] }),
    step(2, { result: {}, failed: true, sources: [hit("https://failed.example/")] }),
    step(3, null),
    step(4, { result: {}, sources: [{ title: "Weather", url: "https://open-meteo.com/" }, hit("http://www.a.example/x/", "two"), hit("https://b.example/", "text")] }),
  ];

  const numbered = numberSources(steps);

  assert.deepEqual(numbered, [
    { n: 1, title: "T https://a.example/x", url: "https://a.example/x", site: "a.example", date: "03 Nov 2026", excerpt: "one\ntwo" },
    { n: 2, title: "T https://b.example/", url: "https://b.example/", site: "b.example", excerpt: "text" },
    { n: 3, title: "Weather", url: "https://open-meteo.com/", site: "open-meteo.com", excerpt: "" },
  ]);
  assert.deepEqual(numberSources([...steps].reverse()), numbered, "the order of the steps is their index");
  assert.deepEqual(numberSources(steps.slice(0, 2)), [{ ...numbered[0], excerpt: "one" }, numbered[1]], "later steps change no number");
  assert.equal((steps[1].output as ToolOutput).sources!.length, 2);
  assert.deepEqual(numberSources([]), []);
});
