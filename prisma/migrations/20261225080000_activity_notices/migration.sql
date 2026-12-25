-- Telling the person what their agents did, as it happens, whether or not
-- anything is waiting on them. "important" is the default: access gained or
-- lost, sign-ins and sites, but not the routine checks a busy agent makes.
ALTER TABLE "User" ADD COLUMN "activityNotices" TEXT NOT NULL DEFAULT 'important';
ALTER TABLE "User" ADD COLUMN "activityToldUpTo" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "activityToldAt" TIMESTAMP(3);

-- Finding what is new for one person, which is what the job does every tick.
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");
