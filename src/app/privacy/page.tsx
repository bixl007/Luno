import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { SiteFooter } from "@/components/landing/SiteFooter";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Luno saves, which services receive it, and how to download or delete it.",
};

/** Every service that receives data. Add one here in the same change that starts using it. */
const SERVICES = [
  {
    name: "Groq",
    role: "AI",
    gets: "Your message, recent messages of the same chat, the files sent with them, your personal settings, what you asked Luno to remember, and the results of any searches, opened pages and code.",
    does: "Groq says it does not train AI on this unless its customer allows it, and does not normally keep it. It may record some of it for up to 30 days to look into faults or misuse.",
  },
  {
    name: "Google Gemini",
    role: "AI",
    gets: "The same as Groq. It also gets the first message of every new chat that is not private, to write the chat's title, even when another AI answers, and your search words when the other search services find nothing. PDFs and HEIC photos are only read by Gemini, and research answers are only written by it.",
    does: "Luno uses the free version. Google may use what it receives to improve its products, and people who check its quality may read it. Google asks you not to send it anything sensitive or personal.",
  },
  {
    name: "OpenRouter",
    role: "AI",
    gets: "The same as Groq.",
    does: "It passes your message on to free AI models run by other companies. Some of them may keep it and use it to train their AI.",
  },
  {
    name: "DuckDuckGo, Bing, Google News and Wikipedia",
    role: "Web search",
    gets: "The search words, not the rest of the chat. The AI writes them from your message and the chat, so they can contain details you wrote. Nothing from a private chat is sent to them.",
    does: "They answer the search. They see Luno's server, not your device. Luno also opens pages it finds, or whose address you wrote, and those websites see a visit from Luno's server.",
  },
  {
    name: "Open-Meteo",
    role: "Weather and local time",
    gets: "The name and position of the place, when you ask about its weather or time.",
    does: "It answers with the weather.",
  },
  {
    name: "jsDelivr",
    role: "Files for running Python",
    gets: "Your internet address, when an answer runs Python code. The code runs in your own browser, which fetches Python from jsDelivr.",
    does: "It sends the files. It does not get your messages or the code.",
  },
  {
    name: "Clerk",
    role: "Sign-in",
    gets: "Your email address, your name if you give it, how you sign in, and when.",
    does: "It keeps your sign-in and checks that it is you. It may use another company, Cloudflare, to check that you are not a robot.",
  },
  {
    name: "Neon",
    role: "Database",
    gets: "Everything Luno saves, listed above.",
    does: "It stores it for Luno.",
  },
  {
    name: "Vercel",
    role: "Runs the website",
    gets: "Everything you send to Luno and everything it answers passes through its servers. It also sees your internet address.",
    does: "It runs Luno. The logs Luno writes there hold numbers, times and error codes, not what you wrote.",
  },
];

const link = "rounded-sm text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-12 space-y-4">
      <h2 className="font-display text-2xl text-foreground">{title}</h2>
      {children}
    </section>
  );
}

const List = ({ children }: { children: React.ReactNode }) => <ul className="list-disc space-y-2 pl-5 marker:text-subtle-foreground">{children}</ul>;

export default function PrivacyPage() {
  return (
    <div className="min-h-dvh bg-background">
      <header className="mx-auto w-full max-w-3xl px-5 pt-6 sm:px-8">
        <Link href="/" aria-label="Luno home" className="inline-block rounded-md">
          <Logo />
        </Link>
      </header>

      <main className="mx-auto w-full max-w-3xl px-5 pt-12 pb-20 leading-relaxed text-muted-foreground sm:px-8">
        <h1 className="font-display text-4xl text-foreground sm:text-5xl">Your data in Luno</h1>
        <p className="mt-3 text-sm text-subtle-foreground">Last changed on 25 December 2026</p>
        <p className="mt-6 text-lg text-foreground">
          Luno sends what you write to AI services run by other companies, because they write the answers. Some of them are free and may
          learn from what they receive. Please do not use Luno for medical, legal, financial or work secrets.
        </p>

        <Section title="What Luno saves">
          <List>
            <li>Your email address, and your username if you have one.</li>
            <li>Your chats: your messages, the answers, and the files you attach.</li>
            <li>How each answer was made, such as which AI wrote it, what was searched for and found, and any code that was run with its result.</li>
            <li>
              Your personal settings, such as your nickname and custom instructions. While an answer is being written, a copy of them is kept with it.
            </li>
            <li>What you asked Luno to remember. You can see it, delete it and turn it off in Personalise. While it is off, nothing new is saved and nothing saved is used.</li>
            <li>How many answers you asked for each day, to share the free service fairly.</li>
          </List>
          <p>
            Chats, settings and what Luno remembers stay until you delete them. The daily counts stay until you delete your account.
          </p>
          <p>
            Clerk, which handles sign-in, keeps cookies in your browser so that you stay signed in. Your browser also remembers a few choices
            on your own device, such as the theme, the AI you picked and the reading voice. Luno has no advertising and no visitor tracking.
          </p>
        </Section>

        <Section title="Who receives your data">
          <p>
            Usually one AI service answers. You can choose it in the message box, but if it is busy, or your message is too long for it, another one may take over. Your personal
            settings are sent with every message, in private chats too. If an answer is cut off, Luno can continue it later, even when you have
            closed the page, and then sends the chat to an AI service again.
          </p>
          <ul className="space-y-3">
            {SERVICES.map(({ name, role, gets, does }) => (
              <li key={name} className="rounded-xl border border-border bg-card p-5">
                <h3 className="font-medium text-foreground">
                  {name} <span className="font-normal text-subtle-foreground">· {role}</span>
                </h3>
                <p className="mt-2"><span className="text-foreground">What it gets:</span> {gets}</p>
                <p className="mt-1"><span className="text-foreground">What it does with it:</span> {does}</p>
              </li>
            ))}
          </ul>
          <p>
            Read aloud uses your browser&rsquo;s own voices. With some voices, the browser sends the text to the company that makes it.
          </p>
        </Section>

        <Section title="Private chat">
          <p>You can make a new chat private with the Private button in the message box. Then:</p>
          <List>
            <li>Only one AI service, Groq, is used. If Groq is busy or your message is too long for it, Luno tells you and asks no other AI.</li>
            <li>There is no web search, no weather lookup, no code and no title written by AI. What Luno remembers is not used, and nothing is added to it.</li>
            <li>
              24 hours after its last message, Luno stops showing the chat. It is then deleted the next time Luno cleans up, which happens when
              someone sends a message.
            </li>
          </List>
          <p>It is not secret: the message still passes through Vercel, is saved in the database until then, and is read by Groq.</p>
        </Section>

        <Section title="Download or delete your data">
          <List>
            <li>
              <span className="text-foreground">Download:</span> open Personalise, at the bottom of the chat list, and choose Download
              my data. You get one file with your account details, settings, chats, messages, files and what Luno remembers. Not in it are the
              notes on how each answer was made, the daily counts, an answer that is still being written, and a private chat whose
              24 hours are over but which has not been deleted yet.
            </li>
            <li><span className="text-foreground">Delete a chat:</span> its messages, files and notes are deleted with it.</li>
            <li><span className="text-foreground">Delete everything:</span> open Personalise and choose Delete my account. What Luno remembers and your sign-in are deleted too.</li>
          </List>
          <p>
            Deleted data can still be recovered from the database&rsquo;s history for up to 6 hours. After that it is gone from Luno. Luno cannot take
            back what the services above have already received.
          </p>
        </Section>

        <Section title="What Luno does not promise">
          <List>
            <li>Luno is not end-to-end encrypted. Its server has to read a message to answer it, and the person who runs Luno can read the database.</li>
            <li>The database can be reached from any internet address by someone who has its password.</li>
            <li>Nobody independent has checked Luno&rsquo;s security.</li>
          </List>
        </Section>

        <Section title="Who runs Luno">
          <p>
            Luno is a personal project by{" "}
            <a href="https://xyrix.fun/" target="_blank" rel="noopener noreferrer" className={link}>Bishal Baira</a>.
          </p>
        </Section>
      </main>
      <SiteFooter />
    </div>
  );
}
