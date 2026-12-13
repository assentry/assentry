import { Router } from "express";
import { z } from "zod";
import { PartnerRequest, requirePartner } from "../lib/partnerAuth";
import { collectSignIn, SiteNotVerifiedError, startSignIn } from "../lib/signIn";

// Partner side of browser-agent sign-in (see lib/signIn.ts). Both calls use
// the site's API key, so only the site's own server can start or collect.
export const signInRouter = Router();
signInRouter.use(requirePartner);

signInRouter.post("/", async (req: PartnerRequest, res) => {
  let request;
  try {
    request = await startSignIn(req.partner!.id);
  } catch (err) {
    if (err instanceof SiteNotVerifiedError) {
      return res.status(403).json({
        error: "this app's domain isn't verified yet; verify it in the Assentry developer console to enable agent sign-in",
      });
    }
    throw err;
  }
  res.status(201).json({ requestId: request.id, code: request.code, expiresAt: request.expiresAt });
});

const collectSchema = z.object({
  requestId: z.string().uuid(),
  // The secret the agent handed to the site in the browser being signed in.
  collectSecret: z.string().max(64).optional(),
});

signInRouter.post("/collect", async (req: PartnerRequest, res) => {
  const parsed = collectSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  res.json(await collectSignIn(req.partner!.id, parsed.data.requestId, parsed.data.collectSecret));
});
