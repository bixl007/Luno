import { NextResponse, type NextRequest } from "next/server";
import { errorSummary } from "@/lib/errorSummary";

/** Wraps a route handler: anything it throws is logged by `errorSummary` and answered with a plain 500. */
export const route = (handler: (req: NextRequest) => Promise<Response>) => async (req: NextRequest): Promise<Response> => {
  try {
    return await handler(req);
  } catch (error) {
    console.error(`${req.method} ${req.nextUrl.pathname} failed:`, errorSummary(error));
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
};

/** The request's JSON object, or null if the body is anything else. */
export async function readBody(req: NextRequest): Promise<Record<string, any> | null> {
  const body = await req.json().catch(() => null);
  return body && typeof body === "object" ? body : null;
}
