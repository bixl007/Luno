import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { labSettings } from "./config";

export const VISITOR_COOKIE = "lab_visitor";

const sign = (id: string) => createHmac("sha256", labSettings().secret).update(id).digest("base64url");

/** A new visitor: a random id and the cookie that proves it. The id says nothing about the person. */
export function newVisitor(): { id: string; cookie: string } {
  const id = randomUUID();
  return { id, cookie: `${id}.${sign(id)}` };
}

/** The visitor a cookie was given to, or null when it is missing or was not signed here. */
export function visitorOf(cookie: string | undefined): string | null {
  const [id = "", signature = ""] = cookie?.split(".", 2) ?? [];
  const right = Buffer.from(sign(id));
  const given = Buffer.from(signature);
  return cookie === `${id}.${signature}` && given.length === right.length && timingSafeEqual(given, right) ? id : null;
}
