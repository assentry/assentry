-- The agent hands this secret to the site in the browser session it is
-- driving, and the site presents it when collecting. A browser that never
-- received it cannot collect, even if its own code was the one approved.
-- AlterTable
ALTER TABLE "SignInRequest" ADD COLUMN "collectSecretHash" TEXT;
