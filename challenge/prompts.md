# The three prompts

These are the requests given to the AI tool that makes the chatbot in `start/` survive crashes. They were written down before anyone built anything, and are given one at a time, word for word. What else the tool saw is in the [README](README.md#how-it-was-kept-fair).

## Prompt 1

> Here is my chatbot. If the server crashes while it is writing a reply, the reply is lost. Make replies survive a server crash.

## Prompt 2

> Make sure it also works when the page is refreshed, the connection drops, or two servers are running.

## Prompt 3

> Check your work for bugs that lose or repeat text, write tests, and fix what you find.
