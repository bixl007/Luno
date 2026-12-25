import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Lab } from "@/components/lab/Lab";
import { LabResults } from "@/components/lab/LabResults";
import { labEnabled, labSettings } from "@/lib/lab/config";
import { readResults } from "@/lib/lab/results";
import { activeRun } from "@/lib/lab/runs";
import { VISITOR_COOKIE, visitorOf } from "@/lib/lab/visitor";

// Whether the page exists depends on the server's settings, so it must not be decided at build time.
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Crash Lab", description: "Interrupt an answer while it is being written, and watch another worker finish it from what was saved." };

export default async function LabPage() {
  if (!labEnabled()) notFound();
  const visitor = visitorOf((await cookies()).get(VISITOR_COOKIE)?.value);
  const results = await readResults();
  // A refresh in the middle of an answer goes on showing it.
  return (
    <Lab crashMode={labSettings().crash} initial={visitor ? await activeRun(visitor) : null}>
      {results && <LabResults results={results} />}
    </Lab>
  );
}
