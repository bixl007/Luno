import type { Db, RunEvent, Source } from "@/lib/engine/types";

/**
 * A second log, kept by the database itself: which connection changed which row of a run, in which order. Every worker
 * has a connection name of its own, so this does not depend on what the engine says about itself.
 */
export const JOURNAL = `
CREATE TABLE "SimWrite" (
  n BIGSERIAL PRIMARY KEY, tx TEXT NOT NULL DEFAULT pg_current_xact_id()::text, writer TEXT NOT NULL DEFAULT current_setting('application_name'),
  at TIMESTAMPTZ(3) NOT NULL DEFAULT engine_now(), run TEXT NOT NULL, what TEXT NOT NULL, epoch INT, "wasEpoch" INT, status TEXT, "wasStatus" TEXT,
  "wasLease" TIMESTAMPTZ(3), "wasStop" BOOLEAN, "onlyStop" BOOLEAN, step INT, finished BOOLEAN
);
CREATE FUNCTION sim_run() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO "SimWrite" (run, what, epoch, "wasEpoch", status, "wasStatus", "wasLease", "wasStop", "onlyStop")
  VALUES (NEW.id, 'run', NEW.epoch, OLD.epoch, NEW.status, OLD.status, OLD."leaseUntil", OLD."stopRequested",
    (NEW.epoch, NEW.seq, NEW.status, NEW.takeovers, NEW."leaseUntil") IS NOT DISTINCT FROM (OLD.epoch, OLD.seq, OLD.status, OLD.takeovers, OLD."leaseUntil"));
  RETURN NULL;
END $$;
CREATE FUNCTION sim_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO "SimWrite" (run, what, epoch) VALUES (NEW."runId", 'event', NEW.epoch); RETURN NULL; END $$;
CREATE FUNCTION sim_step() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO "SimWrite" (run, what, epoch, step, finished) VALUES (NEW."runId", 'step', NEW.epoch, NEW.index, NEW.output IS NOT NULL); RETURN NULL;
END $$;
CREATE FUNCTION sim_answer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO "SimWrite" (run, what) VALUES (NEW."runId", 'answer'); RETURN NULL; END $$;
CREATE TRIGGER sim_run AFTER UPDATE ON "Run" FOR EACH ROW EXECUTE FUNCTION sim_run();
CREATE TRIGGER sim_event AFTER INSERT OR UPDATE ON "RunEvent" FOR EACH ROW EXECUTE FUNCTION sim_event();
CREATE TRIGGER sim_step AFTER INSERT OR UPDATE ON "RunStep" FOR EACH ROW EXECUTE FUNCTION sim_step();
CREATE TRIGGER sim_answer AFTER INSERT ON "Message" FOR EACH ROW WHEN (NEW."runId" IS NOT NULL) EXECUTE FUNCTION sim_answer();`;

export type Write = {
  n: number;
  /** Which statement of the run it belongs to: all changes of one statement have the same number. */
  tx: number;
  writer: string;
  at: number;
  run: string;
  what: "run" | "event" | "step" | "answer";
  epoch: number | null;
  wasEpoch: number | null;
  status: string | null;
  wasStatus: string | null;
  wasLease: number | null;
  wasStop: boolean | null;
  onlyStop: boolean | null;
  step: number | null;
  finished: boolean | null;
};
export type Rows = {
  runs: { id: string; clientKey: string; questionId: number; status: string; epoch: number; takeovers: number; seq: number; stopRequested: boolean; ended: boolean }[];
  events: (RunEvent & { runId: string; epoch: number })[];
  steps: { runId: string; index: number; kind: "model" | "tool"; name: string; input: any; output: any; finishedAt: number | null }[];
  answers: { runId: string; content: string; parentId: number; sources: Source[] | null }[];
  memories: { text: string }[];
  writes: Write[];
};

const ms = (column: string) => `(extract(epoch FROM ${column}) * 1000)::float8`;
/** Everything the rules look at, read from the tables. */
export async function readRows(db: Db): Promise<Rows> {
  const all = <T>(sql: string) => db.query<T>(sql);
  return {
    runs: await all(`SELECT id, "clientKey", "questionId", status, epoch, takeovers, seq, "stopRequested", "endedAt" IS NOT NULL AS ended FROM "Run" ORDER BY id`),
    events: await all(`SELECT "runId", seq, epoch, type, data FROM "RunEvent" ORDER BY "runId", seq`),
    steps: await all(`SELECT "runId", index, kind, name, input, output, ${ms(`"finishedAt"`)} AS "finishedAt" FROM "RunStep" ORDER BY "runId", index`),
    answers: await all(`SELECT "runId", content, "parentId", sources FROM "Message" WHERE role = 'assistant' ORDER BY id`),
    memories: await all(`SELECT text FROM "Memory" ORDER BY id`),
    writes: await all(
      `SELECT n::int, dense_rank() OVER (ORDER BY tx::bigint)::int AS tx, writer, ${ms("at")} AS at, run, what, epoch, "wasEpoch", status, "wasStatus", ${ms(`"wasLease"`)} AS "wasLease", "wasStop", "onlyStop", step, finished FROM "SimWrite" ORDER BY "SimWrite".n`,
    ),
  };
}
