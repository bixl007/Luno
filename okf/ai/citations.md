---
type: Capability
title: Citations and their check
description: How sources are numbered, which text counts as a citation, and how code checks that the numbers and dates of a cited sentence are in the text Luno read.
resource: ../../src/lib/ai/citations.ts
tags: [citations, sources, search, check]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:20:26Z }
---

# What it does

`src/lib/ai/citations.ts` and `src/lib/ai/figures.ts` are pure: no clock, network or database.

| Function | Returns |
|---|---|
| `numberSources(steps)` | `NumberedSource[]`: `{ n, title, url, site, date?, excerpt }`, numbered in the order the pages first appeared in a run's finished tool steps. Later steps change no number. A page found twice keeps its number, and its excerpt holds what was read both times |
| `findCitations(text, sources)` | `{ start, end, ns }[]`: where the citations are. The screen should link exactly these and show everything else as plain text |
| `checkCitations(text, sources, now)` | `SavedSource[]`: every source with `claims: { quote, status }[]`. `quote` is a sentence of the answer exactly as written |

The answer's text is never changed.

# What counts as a citation

`[2]`, `[1][2]`, `[1, 2]` and `[1-3]`, when every number has a source. Not: code, formulas, links and link definitions, footnotes, `a[2]`, escaped brackets, and numbers without a source such as `[2026]`.

A figure belongs to the citation that follows it in its sentence; citations side by side share their words; a citation after the full stop belongs to the sentence before. Lines and table rows are separate.

# The check

* **`notFound`**: the sentence cites the source for a number or date that is not in the title, date, address or lines Luno read.
* **`found`**: every figure is there. **This does not prove the claim true**, and the interface must not suggest that it does.
* **No claim** whenever there is doubt. A false "not found" is worse than a missed one.

Numbers are compared by value: `1,000`, `1000`, `1,00,000`, `1 lakh`, `1.5 million` for `1,498,532`, `50%` and "fifty per cent", digits of any script, tables "in millions". Dates are compared by day, month and year in any order and many languages, and a page may leave the year out.

There is no claim for: small counts, names with numbers (iPhone 17), times of day, figures in another unit or currency than the page, totals, differences, shares and rates of figures on the page, dates near today or worked out from "tomorrow", and sources whose text was not kept.

The tests hold 241 sentences that agree with their page and 94 invented ones, all written by hand, not taken from real answers. None of the first kind is marked, and 2 of the second are missed. Those numbers are after tuning: when three of the sets were first tried, 12 of 65, then 5 of 56, then 4 of 61 agreeing sentences were marked, so expect some false marks on real answers.
