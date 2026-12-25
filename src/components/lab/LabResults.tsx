import type { Results } from "@/lib/lab/results";

const count = (value: number) => value.toLocaleString("en");

/** The simulator's last result, as its file has it. */
export function LabResults({ results: { date, commit, dirty, seeds, runs, violations, resets, takeovers, faults, bugs = [] } }: { results: Results }) {
  const kinds = Object.entries(faults).sort(([, a], [, b]) => b - a);
  const facts = [
    ["Simulated histories", seeds],
    ["Answers", runs],
    ["Failures caused", kinds.reduce((sum, [, times]) => sum + times, 0)],
    ["Takeovers", takeovers],
    ["Texts started again", resets],
    ["Broken rules", violations],
  ] as const;
  const missed = bugs.filter((bug) => !bug.found).length;
  return (
    <section aria-labelledby="lab-results" className="mt-14 border-t border-border pt-10">
      <h2 id="lab-results" className="font-display text-3xl">The same engine in a simulator</h2>
      <p className="mt-3 max-w-3xl text-lg leading-relaxed text-muted-foreground">
        One crash is a demonstration. The simulator repeats many, with failures chosen by a random number that can be replayed. Run on{" "}
        {new Date(date).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" })} at commit <code className="font-mono">{commit.slice(0, 7)}</code>
        {dirty && ", with uncommitted changes"}.
      </p>
      <dl className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-6">
        {facts.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border bg-card px-4 py-3">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-2xl font-semibold tabular-nums">{count(value)}</dd>
          </div>
        ))}
      </dl>
      {bugs.length > 0 && (
        <p className="mt-4 text-lg">
          <span className="font-semibold">Planted bugs found</span> {bugs.length - missed} of {bugs.length}. To show that the simulator notices mistakes, some were put into a copy of the engine on purpose.
        </p>
      )}
      <h3 className="mt-6 text-base font-semibold">Failures by kind</h3>
      <ul className="mt-2 grid gap-x-10 text-base sm:grid-cols-2">
        {kinds.map(([kind, times]) => (
          <li key={kind} className="flex justify-between gap-4 border-b border-border py-1.5">
            <span>{kind}</span> <span className="tabular-nums">{count(times)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
