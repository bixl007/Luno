---
type: UI Component
title: Python sandbox
description: Runs Python written by the model in the reader's browser, in a frame that has no access to the app.
resource: ../../src/lib/python/runPython.ts
tags: [ui, python, security, sandbox]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T15:39:40Z }
---

`runPython(code, { signal, onProgress })` gives `{ ok, stdout, stderr, images, error?, seconds }`. It needs no component: it adds a hidden frame to the page and removes it at the end. It only rejects when cancelled, with the signal's reason; every other failure is `ok: false` with an `error`. The chat does not use it yet.

The code may come from a model that read a hostile page, so it is treated as hostile, and so is its result: show it as text, and pictures as images made from the bytes.

# How a run goes

1. The page opens `public/python-sandbox.html` in `<iframe sandbox="allow-scripts">` and sends it the code and a random token.
2. The frame starts a worker, which loads Pyodide 314.0.8 and the packages the code imports from jsDelivr (90 seconds at most, reported through `onProgress`).
3. The frame tells the page that the code starts. The page's 20 second limit begins there, and removing the frame ends even an endless loop (Chrome may take a few seconds to end a busy worker).
4. The worker sends one message: the output, the open matplotlib figures as PNG, and the error. The frame ends the worker, cuts the message to size and passes it on with the token. The page checks the window it came from, the token and the shape, takes out characters the database cannot store, and cuts again.

Limits (`PYTHON_LIMITS`): 20,000 characters each of output and error output, 4,000 of the error, 4 pictures, 500,000 bytes of pictures together, 16 million pixels a picture.

# What keeps the code in

* The frame has no origin: no cookies, no storage, no access to the page, no popups, forms or navigation of the page.
* The code is in a worker, so it has no document or window at all, and it never sees the token.
* The frame's own policy in `next.config.ts` allows connections only to the Pyodide folder on jsDelivr. The same policy takes the origin away when the address is opened directly, and lets only the app frame it. The page's script is allowed by its hash, so restart the server after editing it.
* The app's other pages still refuse to be framed.

# What it cannot stop

* The code owns the worker, so it can make up its output. That is no more than printing it.
* The policy cannot look at what follows the folder: words added to an address inside it reach jsDelivr's servers. An address that tries to climb out of the folder with encoded slashes also gets there, and jsDelivr answers 403.
* Browsers have no memory or processor limit for a frame. Python's own memory ends at the limit of WebAssembly, but a hostile program can use more and may crash the tab. How a browser behaves then has not been tried.
* In a tab that has been in the background for minutes, browsers run timers late, so the limits can last longer.

# Notes

* The worker is a classic worker with `importScripts` removed. Pyodide asks for a module worker, but Chrome does not start one from a blob in a frame without an origin (tried on 2026-12-25).
* `npm run test:browser` checks all this in a real Chrome, see [testing](/operations/testing.md). Safari, Firefox and phones have not been tried.
