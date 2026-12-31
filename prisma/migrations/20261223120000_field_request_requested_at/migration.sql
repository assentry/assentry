-- Each ask for a detail is reached on its own: the time it was last asked.
ALTER TABLE "FieldRequest" ADD COLUMN "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "FieldRequest" SET "requestedAt" = "createdAt";
