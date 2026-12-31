import { Router } from "express";
import { z } from "zod";
import { answerPermissionRequest } from "../lib/permissionRequest";
import { prisma } from "../lib/prisma";
import { AuthedRequest, requireUser } from "../lib/userAuth";

export const grantsRouter = Router();
grantsRouter.use(requireUser);

const createGrantSchema = z.object({
  agentId: z.string().uuid(),
  consentedFields: z.array(z.string()).default([]),
  expiresInMinutes: z.number().int().positive().max(60 * 24 * 30), // cap at 30 days
});

// Issuing a grant is the consent act itself: the person authorising a
// specific agent to share specific details, for a bounded time.
grantsRouter.post("/", async (req: AuthedRequest, res) => {
  const parsed = createGrantSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { agentId, consentedFields, expiresInMinutes } = parsed.data;

  const agent = await prisma.agent.findFirst({
    where: { id: agentId, userId: req.userId!, revokedAt: null },
  });
  if (!agent) {
    return res.status(404).json({ error: "agent not found or revoked" });
  }

  const expiresAt = new Date(Date.now() + expiresInMinutes * 60_000);
  const grant = await prisma.grant.create({
    data: {
      userId: req.userId!,
      agentId,
      consentedFields,
      expiresAt,
    },
  });

  await prisma.auditLog.create({
    data: {
      userId: req.userId!,
      agentId,
      grantId: grant.id,
      action: "grant_created",
      result: "allowed",
      reason: "ok",
      metadata: { expiresAt },
    },
  });

  // An agent waiting on the person for a permission can carry on now.
  await answerPermissionRequest(agentId, grant.id);

  // No credential here: the agent gets one per site, through its own
  // Assentry connection, bound to that site's verified domain.
  res.status(201).json({ grant });
});

const updateGrantSchema = z.object({
  consentedFields: z.array(z.string()).default([]),
  expiresInMinutes: z.number().int().positive().max(60 * 24 * 30),
});

// Update a permission in place instead of granting another: the details it may
// share and how long it lasts from now. An expired or revoked permission comes
// back this way too, starting fresh: its old sign-ins stay ended and passes
// issued before now stop working. Every change is logged against the permission.
grantsRouter.patch("/:id", async (req: AuthedRequest, res) => {
  const parsed = updateGrantSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { consentedFields, expiresInMinutes } = parsed.data;

  const grant = await prisma.grant.findFirst({
    where: { id: req.params.id, userId: req.userId! },
    include: { agent: true },
  });
  if (!grant) return res.status(404).json({ error: "grant not found" });
  if (grant.agent.revokedAt) {
    return res.status(409).json({ error: "This agent is revoked. Connect it again to give it a permission." });
  }

  const now = new Date();
  const wasActive = !grant.revokedAt && grant.expiresAt.getTime() > now.getTime();
  const expiresAt = new Date(now.getTime() + expiresInMinutes * 60_000);
  const updated = await prisma.$transaction(async (tx) => {
    if (!wasActive) {
      // Starting fresh: what it signed in to before stays ended.
      await tx.signInRequest.updateMany({
        where: { grantId: grant.id, collectedAt: { not: null }, endedAt: null },
        data: { endedAt: now },
      });
    }
    return tx.grant.update({
      where: { id: grant.id },
      data: {
        consentedFields,
        expiresAt,
        revokedAt: null,
        ...(wasActive ? {} : { renewedAt: now }),
      },
    });
  });

  await prisma.auditLog.create({
    data: {
      userId: req.userId!,
      agentId: grant.agentId,
      grantId: grant.id,
      action: "grant_updated",
      result: "allowed",
      reason: wasActive ? "ok" : "renewed",
      metadata: {
        expiresAt,
        previousFields: grant.consentedFields,
        consentedFields,
        previousExpiresAt: grant.expiresAt,
        renewed: !wasActive,
        ...(grant.revokedAt ? { wasRevoked: true } : {}),
      },
    },
  });

  // An agent waiting on the person for this permission can carry on now.
  await answerPermissionRequest(grant.agentId, grant.id);

  res.json({ grant: updated });
});

grantsRouter.get("/", async (req: AuthedRequest, res) => {
  const grants = await prisma.grant.findMany({
    where: { userId: req.userId! },
    orderBy: { createdAt: "desc" },
  });
  res.json({ grants });
});

grantsRouter.post("/:id/revoke", async (req: AuthedRequest, res) => {
  const grant = await prisma.grant.findFirst({
    where: { id: req.params.id, userId: req.userId! },
  });
  if (!grant) return res.status(404).json({ error: "grant not found" });

  await prisma.grant.update({
    where: { id: grant.id },
    data: { revokedAt: new Date() },
  });

  await prisma.auditLog.create({
    data: {
      userId: req.userId!,
      agentId: grant.agentId,
      grantId: grant.id,
      action: "grant_revoked",
      result: "allowed",
      reason: "user_requested",
      metadata: {},
    },
  });

  res.json({ ok: true });
});
