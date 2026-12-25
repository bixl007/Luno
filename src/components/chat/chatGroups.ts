import type { Chat } from "./types";

/** The list in parts, each in the order it came: pinned chats, then by the reader's own calendar days. Empty parts are left out. */
export function groupChats(chats: Chat[], now = new Date()): { name: string; chats: Chat[] }[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const nameOf = ({ pinned, updatedAt }: Chat) => {
    if (pinned) return "Pinned";
    const at = updatedAt ? Date.parse(updatedAt) : now.getTime(); // a chat made a moment ago has no date yet
    return at >= today ? "Today" : at >= yesterday ? "Yesterday" : "Earlier";
  };
  return ["Pinned", "Today", "Yesterday", "Earlier"].map((name) => ({ name, chats: chats.filter((chat) => nameOf(chat) === name) })).filter((group) => group.chats.length > 0);
}
