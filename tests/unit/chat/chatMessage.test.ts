import { test, before } from "node:test";
import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as cheerio from "cheerio";
import { ThemeProvider } from "@/components/theme/ThemeProvider";

let ChatMessage: typeof import("@/components/chat/ChatMessage").default;

before(async () => {
  // tsx compiles the components' JSX to `React.createElement`.
  Object.assign(globalThis, { React });
  ({ default: ChatMessage } = await import("@/components/chat/ChatMessage"));
});

const render = (message: string) => cheerio.load(renderToStaticMarkup(createElement(ThemeProvider, null, createElement(ChatMessage, { message }))));
const linksOf = ($: cheerio.CheerioAPI) => $("a").get().map((a) => [$(a).attr("href"), $(a).text()]);

test("an image is shown as an external link with its alt text", () => {
  const $ = render("Look: ![A red fox](https://pics.example/fox.png?a=1)");

  assert.equal($("img").length, 0);
  assert.deepEqual(linksOf($), [["https://pics.example/fox.png?a=1", "A red fox"]]);
  assert.equal($("a").attr("target"), "_blank");
  assert.equal($("a").attr("rel"), "noopener noreferrer");
});

test("an image without alt text is called Image", () => {
  assert.deepEqual(linksOf(render("![](https://pics.example/a.png) ![ ](https://pics.example/b.png)")), [
    ["https://pics.example/a.png", "Image"],
    ["https://pics.example/b.png", "Image"],
  ]);
});

test("a reference-style image is a link too", () => {
  const $ = render("![Fox][pic]\n\n[pic]: https://pics.example/fox.png");

  assert.equal($("img").length, 0);
  assert.deepEqual(linksOf($), [["https://pics.example/fox.png", "Fox"]]);
});

test("an image inside a link becomes the link's text, without a second link", () => {
  const $ = render("[![Fox](https://pics.example/fox.png)](https://site.example/) and [**![Cat](https://pics.example/cat.png)**](https://cats.example/)");

  assert.equal($("img").length, 0);
  assert.deepEqual(linksOf($), [["https://site.example/", "Fox"], ["https://cats.example/", "Cat"]]);
});

test("an image whose address cannot be linked shows its alt text only", () => {
  const $ = render("![Dot](data:image/png;base64,AAAA)");

  assert.equal($("img").length, 0);
  assert.equal($("a").length, 0);
  assert.equal($("p").text(), "Dot");
});

test("a rendered message holds text and links only", () => {
  const $ = render('<img src="https://pics.example/x.png"> <iframe src="https://x.example"></iframe>\n\n<style>@import "https://x.example/a.css"</style>\n\n| ![T](https://pics.example/t.png) |\n|---|\n| ![C](https://pics.example/c.png) |\n\n```html\n<img src="https://pics.example/y.png">\n```');

  assert.equal($("img, iframe, style, link, script, video, audio, object, embed, source").length, 0);
  assert.equal($("[src], [srcset], [style*='url(']").length, 0);
});

test("a code block without a language is a block of its own, and inline code stays inline", () => {
  const $ = render("Use `npm test`:\n\n```\n$ npm test\nok\n```");

  assert.equal($("pre code.rounded-md").length, 0);
  assert.match($("pre > div").text(), /^text\$ npm test\nok$/);
  assert.equal($("p code").text(), "npm test");
});
