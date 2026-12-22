-- The agent whose sign-in made a site ask for a detail, so that agent's
-- mute and ring rules cover the request.
ALTER TABLE "FieldRequest" ADD COLUMN "agentId" TEXT;
