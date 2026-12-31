import { issueCredential } from "./credential";
import { normaliseDomain } from "./domain";
import { logAgentAttempt } from "./agentAttempt";
import { askPersonForPermission } from "./permissionRequest";
import { prisma } from "./prisma";
import { askPersonAboutSite } from "./siteApproval";

export interface AgentGrantSummary {
  id: string;
  consentedFields: string[];
  expiresAt: Date;
  createdAt: Date;
}

// Shared by the REST /agent/* routes (used by the local connector) and the
// hosted MCP server's tool handlers (used by the real OAuth-connected
// client), both are the same capability, just reached over a different
// transport, so the business logic lives in exactly one place.
export async function listGrantsForAgent(agentId: string): Promise<AgentGrantSummary[]> {
  return prisma.grant.findMany({
    where: { agentId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, consentedFields: true, expiresAt: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
}

// A credential fetched over the connector is carried by the agent itself, so
// it is kept short: if one is intercepted it can only be replayed at that one
// site for minutes, not for the life of the permission. Agents fetch a fresh
// one right before acting. (Browser sign-ins are different: there the
// credential goes straight to the site's own cookie and never reaches the
// agent, so it keeps the permission's lifetime.)
export const DIRECT_CREDENTIAL_TTL_MS = 15 * 60 * 1000;

export type CredentialOutcome =
  | { ok: true; credential: string; expiresAt: Date; siteName: string; site: string }
  | { ok: false; error: "grant_not_found" | "grant_revoked" | "grant_expired" | "unknown_site" }
  | { ok: false; error: "awaiting_person"; siteName: string; site: string }
  | { ok: false; error: "awaiting_permission"; siteName: string | null; site: string | null };

/**
 * A credential for presenting in an Authorization header, issued for one
 * participating site (by its verified domain): it's refused anywhere else.
 */
export async function issueCredentialForAgentGrant(
  agentId: string,
  grantId: string,
  siteDomain: string
): Promise<CredentialOutcome> {
  const outcome = await issueCredentialFor(agentId, grantId, siteDomain);
  // Not issued: logged for the person to see, refused or waiting on them.
  if (!outcome.ok) {
    const domain = normaliseDomain(siteDomain);
    const site = domain ? await prisma.partner.findFirst({ where: { domain }, select: { id: true } }) : null;
    await logAgentAttempt(agentId, "pass", outcome.error === "awaiting_person" ? "awaiting_site" : outcome.error, {
      partnerId: site?.id ?? null,
      grantId,
      siteDomain: domain || siteDomain,
    });
  }
  return outcome;
}

async function issueCredentialFor(
  agentId: string,
  grantId: string,
  siteDomain: string
): Promise<CredentialOutcome> {
  const grant = await prisma.grant.findFirst({ where: { id: grantId, agentId } });
  if (!grant) return { ok: false, error: "grant_not_found" };

  const domain = normaliseDomain(siteDomain);
  const site = domain
    ? await prisma.partner.findFirst({ where: { domain, domainVerifiedAt: { not: null }, revokedAt: null } })
    : null;

  // Ran out or withdrawn: instead of failing, ask the person to renew it (in the
  // app, then by ringing). The agent waits for them with wait_for_person.
  if (grant.revokedAt || grant.expiresAt.getTime() < Date.now()) {
    await askPersonForPermission(grant.userId, agentId, { partnerId: site?.id ?? null, grantId: grant.id });
    return { ok: false, error: "awaiting_permission", siteName: site?.name ?? null, site: site?.domain ?? null };
  }
  if (!site || !site.domain) return { ok: false, error: "unknown_site" };

  // First time for this site: the person allows it in the app first.
  if ((await askPersonAboutSite(grant.userId, site.id, agentId)) !== "allowed") {
    return { ok: false, error: "awaiting_person", siteName: site.name, site: site.domain };
  }

  const expiresAt = new Date(Math.min(grant.expiresAt.getTime(), Date.now() + DIRECT_CREDENTIAL_TTL_MS));
  const credential = await issueCredential({ grantId: grant.id, site: site.domain }, expiresAt);

  await prisma.auditLog.create({
    data: {
      userId: grant.userId,
      agentId: grant.agentId,
      grantId: grant.id,
      partnerId: site.id,
      action: "credential_issued",
      result: "allowed",
      reason: "ok",
      metadata: { site: site.domain },
    },
  });

  return { ok: true, credential, expiresAt, siteName: site.name, site: site.domain };
}
