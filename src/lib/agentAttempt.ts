import { prisma } from "./prisma";

// Every time an agent tries something for the person and it doesn't go
// straight through, it's logged, so the person can see it in Activity: what the
// agent tried, where, and why it was refused or what it's waiting for. Held
// attempts (waiting on the person) are "allowed" with an awaiting_* reason;
// refusals are "denied" with the reason the agent was given.

export type AttemptVia = "sign_in" | "pass";

export async function logAgentAttempt(
  agentId: string,
  via: AttemptVia,
  reason: string,
  opts: { partnerId?: string | null; grantId?: string | null; siteDomain?: string | null } = {},
): Promise<void> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, select: { userId: true } });
  if (!agent) return;
  await prisma.auditLog.create({
    data: {
      userId: agent.userId,
      agentId,
      grantId: opts.grantId ?? null,
      partnerId: opts.partnerId ?? null,
      action: "agent_attempt",
      result: reason.startsWith("awaiting_") ? "allowed" : "denied",
      reason,
      metadata: { via, ...(opts.siteDomain ? { siteDomain: opts.siteDomain } : {}) },
    },
  });
}
