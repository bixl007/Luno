// Compares what is on a screen at the end with the text the model is known to give. It knows nothing about the systems.
export type Message = { role: string; content: string };

export type Verdict = {
  /** The question once and the whole reply once, word for word, and nothing else. */
  complete: boolean;
  /** Words of the reply that are missing. */
  lost: number;
  /** Words of the reply that are there a second time. */
  repeated: number;
  /** Words the model never wrote, such as a notice inside the reply. */
  added: number;
  /** The end of the reply never came. */
  unfinished: boolean;
  /** How many times the question is there. */
  questions: number;
};

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);
const replyOf = (messages: Message[]) => messages.filter(({ role }) => role === "assistant").map(({ content }) => content);

/** For each word of the reply, whether it is in `there` in the right order, by the longest common subsequence. */
function matched(reply: string[], there: string[]): boolean[] {
  const longest = Array.from({ length: reply.length + 1 }, () => new Uint32Array(there.length + 1));
  for (let i = reply.length - 1; i >= 0; i--)
    for (let j = there.length - 1; j >= 0; j--)
      longest[i][j] = reply[i] === there[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
  const found = reply.map(() => false);
  for (let i = 0, j = 0; i < reply.length && j < there.length; )
    if (reply[i] === there[j]) (found[i++] = true), j++;
    else if (longest[i + 1][j] >= longest[i][j + 1]) i++;
    else j++;
  return found;
}

export function judge(question: string, answer: string, messages: Message[]): Verdict {
  const reply = wordsOf(answer);
  const there = wordsOf(replyOf(messages).join(" "));
  const found = matched(reply, there);
  const kept = found.filter(Boolean).length;
  const known = new Set(reply);
  const added = there.filter((word) => !known.has(word)).length;
  const questions = messages.filter(({ role, content }) => role === "user" && content.trim() === question).length;
  const lost = reply.length - kept;
  const repeated = there.length - kept - added;
  return { complete: !lost && !repeated && !added && questions === 1, lost, repeated, added, unfinished: !found.at(-1), questions };
}

const plain = (messages: Message[]) => wordsOf(replyOf(messages).join(" ")).join(" ");

/** Whether a stopped reply is a beginning of the answer with at least the `shown` characters seen before, and stayed like that. */
export const judgeStop = (answer: string, shown: number, screen: Message[], saved: Message[]) =>
  plain(screen) === plain(saved) && answer.startsWith(plain(saved)) && plain(saved).length < answer.length && plain(saved).length >= answer.slice(0, shown).trim().length;

/** How many characters of the answer are on the screen, counted from its start. */
export function progress(answer: string, messages: Message[]): number {
  const same = (text: string) => {
    let length = 0;
    while (length < text.length && text[length] === answer[length]) length++;
    return length;
  };
  const replies = replyOf(messages);
  return Math.max(same(replies.join("")), same(replies.at(-1) ?? ""));
}

/** The longest time after `from` in which no new text appeared, in ms; null when the reply never got to its end. */
export function longestPause(seen: { at: number; shown: number }[], from: number, length: number): number | null {
  let most = 0;
  let last = from;
  let longest = 0;
  for (const { at, shown } of seen) {
    if (shown <= most) continue;
    most = shown;
    if (at <= from) continue;
    longest = Math.max(longest, at - last);
    last = at;
  }
  return most >= length ? longest : null;
}
