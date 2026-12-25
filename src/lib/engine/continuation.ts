/** How much of a continuation is held back before it is joined to the text that was already saved. */
export const HELD_CHARACTERS = 200;

const words = new Intl.Segmenter("en", { granularity: "word" });
/** Long enough to be a repetition and not a coincidence: "100" followed by "0 people" is a correct continuation. */
const isRepetition = (text: string) =>
  text.length >= 20 && new Set([...words.segment(text)].filter((part) => part.isWordLike).map((part) => part.segment)).size >= 3;

/**
 * Joins what a model wrote, when asked to continue `saved`, to `saved`. `held` is its first HELD_CHARACTERS, or all of
 * it if there was less. "restart" means it began the answer again or wrote nothing, so the step has to be written anew.
 */
export function joinContinuation(saved: string, held: string): { kind: "append"; text: string } | { kind: "restart" } {
  const text = held.trimStart();
  if (!text) return { kind: "restart" };
  for (let length = Math.min(saved.length, text.length); length >= 20; length--) {
    const start = text.slice(0, length);
    if (saved.endsWith(start) && isRepetition(start)) return { kind: "append", text: text.slice(length) };
  }
  const begun = saved.trimStart();
  let same = 0;
  while (same < text.length && text[same] === begun[same]) same++;
  return isRepetition(text.slice(0, same)) ? { kind: "restart" } : { kind: "append", text: held };
}
