import { NextResponse, type NextRequest } from "next/server";
import { route } from "@/lib/http/route";
import { labEnabled } from "./config";
import { VISITOR_COOKIE, visitorOf } from "./visitor";

export const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** Wraps a route of the Crash Lab: it does not exist on a server that is not the Lab. The handler is told who is visiting. */
export const labRoute = <Rest extends unknown[]>(handler: (req: NextRequest, visitor: string | null, ...rest: Rest) => Promise<Response>) =>
  route(async (req, ...rest: Rest) => (labEnabled() ? handler(req, visitorOf(req.cookies.get(VISITOR_COOKIE)?.value), ...rest) : notFound()));
