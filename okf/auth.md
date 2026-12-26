---
type: Integration
title: Authentication (Clerk)
description: Clerk handles sign-in; middleware guards pages; API routes check the user themselves; a webhook mirrors new and deleted users in the database.
resource: ../src/middleware.ts
tags: [auth, clerk, security]
status: stable
sources:
  - id: clerk-csp
    resource: https://clerk.com/docs/guides/secure/best-practices/csp-headers
    title: Clerk CSP headers guide
generated: { by: claude-code/claude-opus-5-6, at: 2026-12-25T14:31:11Z }
---

# Pieces

* **Pages:** `src/middleware.ts` runs `clerkMiddleware` and calls `auth.protect()` for `/dashboard(.*)` and `/forum(.*)`. Signed-out visitors are redirected to sign in. There is no `/forum` page yet. Sign-in and sign-up pages are `src/app/signin/[[...signin]]` and `src/app/signup/[[...signup]]`.
* **Crash Lab:** a server with `LAB_ENABLED=1` never asks Clerk. It answers only the Lab's addresses ([Crash Lab](/api/lab.md)), and `Providers.tsx` loads nothing from Clerk on `/lab`.
* **API routes:** The middleware also runs for `/api` and `/trpc`, but it does not block them. Each route reads the user with `getAuth(req)` and returns `401` when there is none. See [API](/api/index.md).
* **User records:** Clerk's user id is the primary key of the [User](/data/user.md) table. The [Clerk webhook](/api/clerk-webhook.md) creates the row on `user.created` and deletes the person's data on `user.deleted`. People can delete their own account from Settings ([/api/account](/api/account.md)). [/api/chat](/api/chat.md) and [/api/preferences](/api/preferences.md) also create it on first use if the webhook has not arrived yet (with a placeholder email `<id>@noemail.local`). All of them go through `ensureUser` (`src/lib/db/ensureUser.ts`), which looks a missing person up in Clerk and creates the row only for an existing account (it waits 5 seconds at most, then answers `503`); a person who has a row costs no Clerk call.
* **UI:** `Chat.tsx` uses `useUser` and Clerk's `UserButton`. The home page (a server component) redirects signed-in users to `/dashboard`. Clerk's screens are themed to match, see [design system](/ui/design-system.md).

# Browser headers

`next.config.ts` sends these with every response except the [Python sandbox](/ui/python-sandbox.md), which has its own: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `Content-Security-Policy-Report-Only`. The policy lists the app itself and the hosts in Clerk's CSP guide[^clerk-csp]; the app's own Clerk host is decoded from `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` when the app is built. Report-only means browsers write what it would stop to the console and stop nothing. Development also allows `'unsafe-eval'` for hot reloading. A page that loads something from a new host needs that host in the policy.

# Configuration

Keys and sign-in URLs are listed in [Environment](/operations/environment.md).

[^clerk-csp]: Clerk, "Content Security Policy headers", read on 2026-12-25.
