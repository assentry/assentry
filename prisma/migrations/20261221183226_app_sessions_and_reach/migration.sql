-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "mayRing" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "muted" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "avatarFileId" TEXT,
ADD COLUMN     "reachEmail" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reachEmailAfter" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "reachNotifyAfter" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "reachQuietEnd" TEXT,
ADD COLUMN     "reachQuietStart" TEXT,
ADD COLUMN     "reachRing" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reachRingAfter" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "reachUrgentAfter" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "timeZone" TEXT;

-- CreateTable
CREATE TABLE "AppSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "refreshHash" TEXT NOT NULL,
    "previousHash" TEXT,
    "rotatedAt" TIMESTAMP(3),
    "sessionVersion" INTEGER NOT NULL,
    "deviceName" TEXT,
    "platform" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AppSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Device" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "appSessionId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "pushToken" TEXT,
    "voipToken" TEXT,
    "apnsEnv" TEXT NOT NULL DEFAULT 'production',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Nudge" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "agentId" TEXT,
    "delivered" BOOLEAN NOT NULL DEFAULT false,
    "answeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Nudge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AppSession_refreshHash_key" ON "AppSession"("refreshHash");

-- CreateIndex
CREATE UNIQUE INDEX "AppSession_previousHash_key" ON "AppSession"("previousHash");

-- CreateIndex
CREATE INDEX "AppSession_userId_idx" ON "AppSession"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Device_appSessionId_key" ON "Device"("appSessionId");

-- CreateIndex
CREATE INDEX "Device_userId_idx" ON "Device"("userId");

-- CreateIndex
CREATE INDEX "Nudge_userId_createdAt_idx" ON "Nudge"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Nudge_kind_ref_step_key" ON "Nudge"("kind", "ref", "step");

-- AddForeignKey
ALTER TABLE "AppSession" ADD CONSTRAINT "AppSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_appSessionId_fkey" FOREIGN KEY ("appSessionId") REFERENCES "AppSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Nudge" ADD CONSTRAINT "Nudge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
