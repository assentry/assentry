import { Router } from "express";
import { prisma } from "../lib/prisma";
import { AuthedRequest, requireUser } from "../lib/userAuth";

export const agentsRouter = Router();
agentsRouter.use(requireUser);

const agentListFields = {
  id: true,
  userId: true,
  platform: true,
  label: true,
  createdAt: true,
  revokedAt: true,
} as const;

// Agents are created exclusively through the OAuth consent flow
// (routes/oauthAuthorize.ts), that approval *is* "connecting an agent".
// This router only lists and revokes what already exists; there is no
// manual "create an agent" path, so no secret is ever generated or shown
// here for a human to copy.
agentsRouter.get("/", async (req: AuthedRequest, res) => {
  const agents = await prisma.agent.findMany({
    // Only connections that were completed: one abandoned halfway never held a token.
    where: { userId: req.userId!, secretHash: { not: null } },
    select: agentListFields,
    orderBy: { createdAt: "desc" },
  });
  res.json({ agents });
});

agentsRouter.post("/:id/revoke", async (req: AuthedRequest, res) => {
  const agent = await prisma.agent.findFirst({
    where: { id: req.params.id, userId: req.userId! },
  });
  if (!agent) return res.status(404).json({ error: "agent not found" });

  await prisma.$transaction([
    prisma.agent.update({
      where: { id: agent.id },
      data: { revokedAt: new Date() },
    }),
    // Revoking the agent connection must also kill every grant it holds -
    // otherwise a disconnected agent could still present a live credential.
    prisma.grant.updateMany({
      where: { agentId: agent.id, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);

  res.json({ ok: true });
});

// Deleting is only for agents already revoked (revoking is what cuts off
// access; deleting tidies it away). Its permissions and the sign-ins made
// with them go too. The person's activity history is kept, no longer
// pointing at the deleted agent.
agentsRouter.delete("/:id", async (req: AuthedRequest, res) => {
  const agent = await prisma.agent.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!agent) return res.status(404).json({ error: "agent not found" });
  if (!agent.revokedAt) return res.status(409).json({ error: "revoke this agent before deleting it" });

  const grantIds = (await prisma.grant.findMany({ where: { agentId: agent.id }, select: { id: true } })).map((g) => g.id);
  await prisma.$transaction([
    prisma.auditLog.updateMany({
      where: { userId: req.userId!, OR: [{ agentId: agent.id }, { grantId: { in: grantIds } }] },
      data: { agentId: null, grantId: null },
    }),
    prisma.signInRequest.deleteMany({ where: { grantId: { in: grantIds } } }),
    prisma.grant.deleteMany({ where: { agentId: agent.id } }),
    prisma.oAuthAuthorizationCode.deleteMany({ where: { agentId: agent.id } }),
    prisma.siteApproval.updateMany({ where: { agentId: agent.id }, data: { agentId: null } }),
    prisma.profileValue.updateMany({ where: { agentId: agent.id }, data: { agentId: null } }),
    prisma.agent.delete({ where: { id: agent.id } }),
  ]);
  res.json({ ok: true });
});
