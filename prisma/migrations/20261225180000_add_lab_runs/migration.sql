-- CreateTable
CREATE TABLE "LabRun" (
    "runId" TEXT NOT NULL,
    "question" INTEGER NOT NULL,
    "standIn" BOOLEAN NOT NULL,
    "crashMode" TEXT NOT NULL,
    "crashEpoch" INTEGER,
    "crashedAt" TIMESTAMPTZ(3),
    "workers" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "LabRun_pkey" PRIMARY KEY ("runId")
);

-- AddForeignKey
ALTER TABLE "LabRun" ADD CONSTRAINT "LabRun_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

