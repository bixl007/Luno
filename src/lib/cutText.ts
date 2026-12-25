/** The start of a text, at most `max` characters long, without half an emoji at the end (the database refuses those). */
export const cutText = (text: string, max: number) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
