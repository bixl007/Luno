---
type: UI Component
title: Chat interface
description: Client-side dashboard that lists chats, sends messages, follows replies while they are written, and offers copy, speech and PDF export.
resource: ../../src/components/chat/Chat.tsx
tags: [ui, react, dashboard]
status: stable
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:33:41Z }
---

`/dashboard` (`src/app/dashboard/page.tsx`) renders `Chat` from `src/components/chat/` and is protected by the [auth](/auth.md) middleware. Visual rules are in the [design system](/ui/design-system.md).

# Layout

Sidebar (new chat, search, the list of chats), a slim header (chat title, theme toggle, context panel toggle, Clerk `UserButton`), the conversation, and an optional context panel. The sidebar is a persistent column from the `md` breakpoint (collapsible) and a drawer below it. The context panel is a column from `lg` and a drawer below it.

# Files

`Chat.tsx` owns state and the API calls. `Sidebar.tsx` (with `ChatRow.tsx`, `chatGroups.ts` and `Shortcuts.tsx`), `EmptyState.tsx`, `Composer.tsx` (text, attachments, model picker, Chopper), `SettingsDialog.tsx`, `Companion.tsx`, `MessageBubble.tsx`, `ChatMessage.tsx` and `ContextPanel.tsx` render the pieces; `useMessageActions.ts` holds copy, read-aloud and PDF export (`printMessage.ts` prints); `useRun.ts` connects a reply to the screen; `drafts.ts` holds what is typed but not sent, `sources.ts` finds the pages of a message, `types.ts` the shared types. `src/lib/http/runFollower.ts` follows a reply and has no React in it.

# What it does

* **Chats:** loads the chat list from `GET /api/chat` and a chat with `GET /api/message?chatId=`, which returns `{ messages, activeRun, isPrivate }`. The open chat is kept in the address (`/dashboard?chat=12`), so a refresh comes back to it. `DELETE /api/chat?chatId=` deletes after a confirmation dialog; a failed delete keeps the chat and shows an error. A `401` renews the sign-in once and repeats the request. See [API](/api/index.md).
* **List of chats:** in parts: Pinned, then Today, Yesterday and Earlier by the reader's own calendar days (`chatGroups.ts`). The search box asks `GET /api/chat?q=` 250 ms after typing pauses and shows the results in place of the list. Private chats keep their mark in both. Each row has buttons to pin, rename and delete, which appear on hover and focus and are always there on a touch screen. Rename and pin send `PATCH /api/chat/:id` and show once the server has saved them. Enter or leaving the box saves a new name, Escape keeps the old one.
* **Keyboard shortcuts** (`Shortcuts.tsx`): N new chat, S search, M message box, X stop, ? the list of them, and Escape leaves the message box. They are single keys, so that no browser shortcut is replaced, and do nothing while someone types, with Ctrl, Alt or Cmd, or while a dialog is open. The list has a switch that turns them off in this browser.
* **First screen:** four suggestions (news, a sample file, a calculation, an email) are sent as they are when tapped. The file is a small sample budget that comes with the page. They are hidden while something is in the box, because they would replace it, and the news one is left out in a private chat, which has no web search.
* **Composer:** an auto-growing textarea. Enter sends, Shift+Enter adds a line. A paperclip, drag and drop or paste attaches up to four images, PDFs or text files, and a select picks the model ([models and files](/ai/models-and-files.md)). [Chopper](/ui/personalisation.md) sits on its top edge.
* **Sending:** `POST /api/runs` answers with the id of the [run](/data/run.md) that makes the reply. Each send has a `clientKey`; after a failure the text and files go back into the box, and sending them again unchanged uses the same key, unless the server had refused them, so nothing is asked twice. Any edit makes it a new message with a new key. Text typed meanwhile is kept behind the text given back. A refusal (a limit, full storage, a bad file) is shown in the server's words. `409` means another tab got there first: the chat is loaded again with the reply in progress and the text is kept.
* **During a reply:** the send button is a Stop button (for 600 ms after the button changed, a click on it is ignored: a double click on Send does not stop the reply, and a late click on Stop does not send the draft; Send is shown as off for that time). Stop keeps what was written. Typing and attaching stay possible, and each chat has its own draft. Another chat can be opened and used; coming back follows the reply again.
* **Private chat:** a switch in the message box of a new chat, shown when a Groq model is configured. It offers only the Groq models, and the choice made there is not used for normal chats. The mark belongs to the draft: what is typed or picked while a private chat is being started stays private, also when the chat is left before the server answers, and a failed send brings the mark back with its text. Browsers are told not to refill the box after a refresh or Back. A private chat is marked in the header, the sidebar and under the message box. Whether an existing chat is private is taken from the server only: from the opened chat, or from the list until that is there. Every message carries the mark the person saw, and the server refuses a private message for a normal chat. While neither has said it, there is no mark, no model picker and nothing can be sent.
* **Rendering:** replies go through `ChatMessage.tsx`: `react-markdown` with `remark-gfm`, Prism syntax highlighting (light or dark to match the theme) and a copy button on code blocks. Earlier messages are memoised, so only the reply being written re-renders. The view follows the reply with an instant scroll while it is written, and only if the reader is at the bottom. An image in a reply is shown as a link to it, named by its alt text (or "Image").
* **Activity:** one line says what Luno is doing and opens to the steps so far, a change of server included. A finished answer has "How Luno answered", which loads `GET /api/runs/:id/steps` when opened (`Steps.tsx`).
* **Citations:** `[2]` in an answer becomes a small number (`citations.ts`, a remark plugin). Pointing at it, pressing it or Enter shows the page's title, site, date and the lines Luno read (`Citation.tsx`). `findCitations` of the AI layer decides what is a citation. When a number in the sentence could not be matched to the page, the card and the source list say that in neutral words: the match misses some that are there, so it is not called wrong, and an unmarked claim is not called checked.
* **Versions:** "Answer again" sends `retryOf`, "Edit question" sends `editOf` with the new text. What came after stays saved; `< 2 of 3 >` moves between versions through `PATCH /api/chat/:id`. A refused request puts everything back.
* **Research:** a button for one message (`mode: "research"`), not offered in a private chat.
* **Python:** code a reply waits for is run in this page (`usePython.ts`) and its result sent back; output and charts are shown under the activity line and stay there until the page is closed; later they are in the steps. Leaving the chat cancels it, coming back starts it again while the reply waits.
* **Actions:** Copy a message or a code block to the clipboard, read a message aloud with the browser's speech synthesis (cleaned and chunked, see [personalisation](/ui/personalisation.md)), export a single message to PDF through the browser's print dialog (`printMessage.ts`: the rendered message is copied into a hidden frame with the page's stylesheets and a light print layout, then "Save as PDF" gives selectable text, tables, code and any language; the old `jspdf` text drawing broke on tables, code and non-Latin text). Feedback is shown with `react-hot-toast` through `notify`.
* **Context panel:** lists the steps of the last answer with their time, pages and code. Each step has "Restart from here", a search can be changed and a page left out first (`fork`). It also shows the conversation's title, how many questions were asked, and the **sources** of its replies, as links. They come from `Message.sources`, or from the source list at the end of the text in older messages. Saved sources are also listed under their reply.
* **States:** skeletons while the chat list and a conversation load, an empty-list message, the welcome screen, a line saying what Luno is doing, "Try again" when a conversation cannot be loaded, the number of replies left today when it is 5 or fewer, and error toasts.
* **Identity:** Clerk's `UserButton` and `useUser`.
* **Download my data:** a link in the last section of the settings dialog to [`GET /api/account/export`](/api/account-export.md). The dialog and `FileNote.tsx`, under the file button, say that settings and files go to the AI services, and link to the [privacy page](/ui/privacy-page.md).
* **Delete my account:** in the last section of the settings dialog. It asks first in a `ConfirmDialog` (its buttons are off while the request runs), calls [`DELETE /api/account`](/api/account.md), then signs out to `/`. A failure is shown in the settings dialog.

# Following a reply

`RunFollower` reads `GET /api/runs/:id/events?after=<n>` with the browser's `EventSource`, always from the first event when a chat is opened.

* **Text** is what [`textOf`](/engine/transcript.md) gives for the events so far. Events at or below the last number seen are ignored, so a reconnect neither doubles nor loses text. On `end` the saved message takes its place.
* **Steady speed:** text arrives in groups, and each group is revealed over about 400 ms, redrawn every 60 ms (drawing every word made the screen flicker). With `prefers-reduced-motion` it is shown as it arrives. At the end the whole message is shown at once.
* **After a `reset`** the old text stays on screen until new text replaces it.
* **Dropped connection:** `EventSource` reconnects by itself. After an error response it never does, so the follower waits (1 s, doubling up to 15 s), renews the Clerk session, asks for the status of the address and opens it again after the last event seen. On `204` (ended), `400` and `404` it stops, and the chat is loaded again.
* **Status line:** the label of the tool that is running, "Luno is thinking…" (also when text stands still for 2.5 s), "Picking up where it left off…" after another server took over, or "Reconnecting…".
* Leaving the chat or the page closes the stream and every timer.
