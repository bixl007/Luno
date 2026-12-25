import { before, test } from "node:test";
import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "cheerio";
import { COMPAT_PROVIDERS } from "@/lib/ai/compat";

let html: string;
let text: string;

before(async () => {
  Object.assign(globalThis, { React }); // tsx compiles JSX to `React.createElement`
  const { ThemeProvider } = await import("@/components/theme/ThemeProvider");
  const { default: Privacy } = await import("@/app/privacy/page");
  html = renderToStaticMarkup(createElement(ThemeProvider, null, createElement(Privacy)));
  text = load(html)("main").text();
});

test("the privacy page names every service that receives data", () => {
  const providers = Object.values(COMPAT_PROVIDERS).map((provider) => provider.label);
  for (const name of [...providers, "Vercel", "Neon", "Clerk", "Google Gemini", "DuckDuckGo", "Bing", "Google News", "Wikipedia", "Open-Meteo", "jsDelivr"]) {
    assert.ok(text.includes(name), name);
  }
});

test("the privacy page is linked from the footer, whose other links work from any page", () => {
  const links = load(html)("footer a").map((_, a) => a.attribs.href).get();

  assert.ok(links.includes("/privacy"));
  assert.deepEqual(links.filter((href) => href.startsWith("#")), []);
});
