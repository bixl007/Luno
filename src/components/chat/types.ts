import type { AttachmentMeta } from "@/lib/attachments";
import type { Source } from "@/lib/engine/types";

export type Chat = { id: number; title: string | null; isPrivate?: boolean };
export type Message = {
  id?: number;
  content: string;
  role: string;
  attachments?: AttachmentMeta[] | null;
  sources?: Source[] | null;
  /** The reply is still being written; `status` says what Luno is doing while no text arrives. */
  live?: true;
  status?: string | null;
};
