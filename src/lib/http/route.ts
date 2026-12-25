import { NextResponse, type NextRequest } from "next/server";
import { errorSummary } from "@/lib/errorSummary";

/** Wraps a route handler: anything it throws is logged by `errorSummary` and answered with a plain 500. */
export const route = <Rest extends unknown[]>(handler: (req: NextRequest, ...rest: Rest) => Promise<Response>) => async (req: NextRequest, ...rest: Rest): Promise<Response> => {
  try {
    return await handler(req, ...rest);
  } catch (error) {
    console.error(`${req.method} ${req.nextUrl.pathname} failed:`, errorSummary(error));
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
};

/** Postgres cannot store the null character or half of a surrogate pair. */
const storable = (_key: string, value: unknown) => {
  if (typeof value === "string" && (value.includes("\0") || !value.isWellFormed())) throw new Error("Unstorable text");
  return value;
};

/** The request's JSON object, or null if the body is anything else or holds text the database cannot store. */
export async function readBody(req: NextRequest): Promise<Record<string, any> | null> {
  try {
    const body = JSON.parse(await req.text(), storable);
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/** A row id sent by the client as a number, or null if no row can have it. */
export function readId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id < 2 ** 31 ? id : null;
}
