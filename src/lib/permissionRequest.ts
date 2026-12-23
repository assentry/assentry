import { prisma } from "./prisma";
import { requestMissingDetails } from "./profile";
import { askPersonAboutSite } from "./siteApproval";

// When an agent tries to act for the person without an active permission (it
// ran out, was revoked, or was never set up), the person is asked in the app
// instead of the agent just failing, and reached like anything else waiting
// (lib/reach.ts): a notification, then rings. Renewing or setting up the
// agent's permission answers it and lets the held sign-in go through;
// declining refuses it. Only the person can give a permission; the agent can
// only cause the question to be asked.

const DAY_MS = 24 * 60 * 60 * 1000;

/** The agent's permission request still waiting on the person, if any. */
export async function pendingPermissionRequest(agentId: string, now = new Date()) {
  return prisma.permissionRequest.findFirst({
    where: { agentId, answeredAt: null, declinedAt: null, requestedAt: { gte: new Date(now.getTime() - DAY_MS) } },
  });
}

/**
 * Asks the person to renew (or set up) this agent's permission. Every attempt
 * is its own ask: asking again while an earlier one is still waiting starts the
 * clock afresh, so this attempt gets its own notification and rings, whatever
 * became of the earlier ones. It points at the newest held sign-in.
 */
export async function askPersonForPermission(
  userId: string,
  agentId: string,
  opts: { partnerId?: string | null; signInRequestId?: string | null; grantId?: string | null } = {},
) {
  const now = new Date();
  const pending = await pendingPermissionRequest(agentId, now);
  if (!pending) {
    // Logged against the permission it wants renewed, so it shows in that history.
    await prisma.auditLog.create({
      data: {
        userId,
        agentId,
        grantId: opts.grantId ?? null,
        partnerId: opts.partnerId ?? null,
        action: "permission_requested",
        result: "allowed",
        reason: "awaiting_person",
        metadata: {},
      },
    });
  }
  if (pending) {
    return prisma.permissionRequest.update({
      where: { id: pending.id },
      data: {
        requestedAt: now,
        ...(opts.partnerId ? { partnerId: opts.partnerId } : {}),
        ...(opts.signInRequestId ? { signInRequestId: opts.signInRequestId } : {}),
      },
    });
  }
  return prisma.permissionRequest.upsert({
    where: { agentId },
    create: { userId, agentId, partnerId: opts.partnerId ?? null, signInRequestId: opts.signInRequestId ?? null },
    update: {
      partnerId: opts.partnerId ?? null,
      signInRequestId: opts.signInRequestId ?? null,
      requestedAt: now,
      answeredAt: null,
      declinedAt: null,
    },
  });
}

/**
 * The person renewed or set up the agent's permission: the request is answered,
 * and the sign-ins held for it now point at that permission, so the sites
 * waiting on them can finish signing in.
 */
export async function answerPermissionRequest(agentId: string, grantId: string) {
  const pending = await pendingPermissionRequest(agentId);
  if (!pending) return;
  const now = new Date();
  await prisma.permissionRequest.update({ where: { id: pending.id }, data: { answeredAt: now } });
  const agentGrants = (await prisma.grant.findMany({ where: { agentId }, select: { id: true } })).map((g) => g.id);
  const held = await prisma.signInRequest.findMany({
    where: {
      approvedAt: { not: null },
      collectedAt: null,
      expiresAt: { gt: now },
      OR: [
        { grantId: { in: agentGrants } },
        ...(pending.signInRequestId ? [{ id: pending.signInRequestId, grantId: null }] : []),
      ],
    },
    include: { partner: true },
  });
  if (!held.length) return;
  await prisma.signInRequest.updateMany({ where: { id: { in: held.map((h) => h.id) } }, data: { grantId } });
  const grant = await prisma.grant.findUnique({ where: { id: grantId } });
  if (!grant) return;
  // The next steps of those sign-ins, one question at a time: allowing the site, if
  // it never was, then any details it needs that the person hasn't filled in.
  for (const site of new Map(held.map((h) => [h.partnerId, h.partner])).values()) {
    if ((await askPersonAboutSite(grant.userId, site.id, agentId)) === "allowed") {
      await requestMissingDetails(site, grant);
    }
  }
}

/** The person said no: the held sign-ins are refused, and the agent is told. */
export async function declinePermissionRequest(userId: string, id: string): Promise<boolean> {
  const row = await prisma.permissionRequest.findFirst({ where: { id, userId, answeredAt: null, declinedAt: null } });
  if (!row) return false;
  await prisma.permissionRequest.update({ where: { id: row.id }, data: { declinedAt: new Date() } });
  const latest = await prisma.grant.findFirst({ where: { agentId: row.agentId }, orderBy: { expiresAt: "desc" } });
  await prisma.auditLog.create({
    data: {
      userId,
      agentId: row.agentId,
      grantId: latest?.id ?? null,
      partnerId: row.partnerId,
      action: "permission_request_declined",
      result: "allowed",
      reason: "user_requested",
      metadata: {},
    },
  });
  return true;
}
