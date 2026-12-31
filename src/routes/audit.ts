import { Router } from "express";
import { prisma } from "../lib/prisma";
import { AuthedRequest, requireUser } from "../lib/userAuth";

export const auditRouter = Router();
auditRouter.use(requireUser);

auditRouter.get("/", async (req: AuthedRequest, res) => {
  // ?grantId= narrows it to one permission's whole history (newest first).
  const grantId = typeof req.query.grantId === "string" ? req.query.grantId : undefined;
  // ?action= narrows it to one kind of entry, e.g. reached_you for the person's Notifications.
  const action = typeof req.query.action === "string" ? req.query.action : undefined;
  const logs = await prisma.auditLog.findMany({
    where: { userId: req.userId!, ...(grantId ? { grantId } : {}), ...(action ? { action } : {}) },
    include: {
      agent: { select: { id: true, label: true, platform: true, revokedAt: true } },
      grant: { select: { id: true, consentedFields: true, expiresAt: true, revokedAt: true } },
      partner: { select: { id: true, name: true, domain: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  res.json({ logs });
});
