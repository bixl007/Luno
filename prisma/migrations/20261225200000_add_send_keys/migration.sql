-- CreateTable
CREATE TABLE "SendKey" (
    "userId" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT engine_now(),

    CONSTRAINT "SendKey_pkey" PRIMARY KEY ("userId","clientKey")
);

-- CreateIndex
CREATE INDEX "SendKey_createdAt_idx" ON "SendKey"("createdAt");

-- AddForeignKey
ALTER TABLE "SendKey" ADD CONSTRAINT "SendKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

