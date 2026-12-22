-- Ringing repeats: the first ring a minute in, then every 1, 2, 3 or 5 minutes
-- for 10 minutes (while a site's sign-in page still waits). Replaces the single
-- ring at a chosen time.
ALTER TABLE "User" ADD COLUMN "reachRingEvery" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "User" DROP COLUMN "reachRingAfter";
