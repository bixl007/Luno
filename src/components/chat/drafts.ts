import type { Attachment } from "@/lib/attachments";

/** What a person has typed and attached in one chat but not sent. `isPrivate` counts only for a chat that is not started yet. */
export type Draft = { text: string; files: Attachment[]; isPrivate: boolean; /** Search longer and read more pages. */ isResearch: boolean };

export const EMPTY_DRAFT: Draft = { text: "", files: [], isPrivate: false, isResearch: false };

/** Gives a message that could not be sent back to the box, in front of anything typed since. */
export const giveBack = (sent: Draft, now: Draft): Draft => ({
  text: [sent.text, now.text].filter(Boolean).join("\n\n"),
  files: [...sent.files, ...now.files],
  isPrivate: sent.isPrivate || now.isPrivate,
  isResearch: sent.isResearch || now.isResearch,
});

/** Whether sending `b` is sending `a` again. */
export const isSameDraft = (a: Draft, b: Draft) =>
  a.text === b.text && a.isPrivate === b.isPrivate && a.isResearch === b.isResearch && a.files.length === b.files.length && a.files.every((file, i) => file === b.files[i]);
