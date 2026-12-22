-- A permission brought back after it expired or was revoked starts fresh from here.
ALTER TABLE "Grant" ADD COLUMN "renewedAt" TIMESTAMP(3);
