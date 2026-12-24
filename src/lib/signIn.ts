import crypto from "crypto";
import { issueCredential } from "./credential";
import { normaliseDomain } from "./domain";
import { pairwiseAgentId, pairwiseUserId } from "./pairwise";
import { requestMissingDetails, type MissingDetail } from "./profile";
import { logAgentAttempt } from "./agentAttempt";
import { askPersonForPermission } from "./permissionRequest";
import { prisma } from "./prisma";
import { ASK_TTL_MS } from "./askWindow";
import { askPersonAboutSite, siteStatus } from "./siteApproval";

// Codes are copied by agents, never typed by people, so they're long and
// random rather than memorable: "asq_" + 52 characters from a 31-symbol
// alphabet (capitals and digits without look-alikes: no 0/O, 1/I/L), about
// 258 bits, far beyond any guessing.
const PREFIX = "asq_";
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 52;
const SIGN_IN_TTL_MS = 5 * 60 * 1000;
// When the person first has to allow the site in the app, the code waits as long
// as the ask it is held for (lib/askWindow.ts), so the code and the ask die together.
const AWAITING_PERSON_TTL_MS = ASK_TTL_MS;
// A request approved just before it expired can still be collected briefly.
const COLLECT_GRACE_MS = 60 * 1000;

function randomCode(): string {
  let out = "";
  while (out.length < CODE_LENGTH) {
    for (const byte of crypto.randomBytes(CODE_LENGTH)) {
      // Rejection sampling: 248 is the largest multiple of 31 below 256, so
      // every symbol is equally likely.
      if (byte < 248 && out.length < CODE_LENGTH) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return PREFIX + out;
}

/**
 * The one-time secret an approval returns. Shorter than a sign-in code
 * because it is handed machine to machine and travels in a URL, but still
 * 128 bits of the same alphabet.
 */
function randomSecret(): string {
  let out = "";
  while (out.length < 26) {
    for (const byte of crypto.randomBytes(26)) {
      if (byte < 248 && out.length < 26) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return "ash_" + out;
}

/** Only this fingerprint is stored, so a database leak exposes no live codes. */
function hashCode(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

/** Normalises what an agent passes in: case, spaces, dashes, a missing prefix. */
export function normaliseCode(input: string): string {
  const body = input.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^ASQ/, "");
  return PREFIX + body;
}

/** Constant-time compare of two hex digests of equal length. */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export class SiteNotVerifiedError extends Error {}

export async function startSignIn(partnerId: string) {
  // Agents are told which site a code belongs to by its verified domain,
  // so a site without one can't offer browser-agent sign-in at all.
  const partner = await prisma.partner.findUnique({ where: { id: partnerId } });
  if (!partner?.domain || !partner.domainVerifiedAt) throw new SiteNotVerifiedError();
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const code = randomCode();
      const created = await prisma.signInRequest.create({
        data: { codeHash: hashCode(code), partnerId, expiresAt: new Date(Date.now() + SIGN_IN_TTL_MS) },
        select: { id: true, expiresAt: true },
      });
      // The only time the plain code exists outside the agent's hands.
      return { ...created, code };
    } catch (err) {
      // Unique-code collision: try a fresh one.
      if ((err as { code?: string }).code !== "P2002") throw err;
    }
  }
  throw new Error("could not allocate a sign-in code");
}

export type ApproveOutcome =
  | {
      ok: true;
      siteName: string;
      siteDomain: string;
      collectSecret: string;
      sharedFields: string[];
      missing: MissingDetail[];
      awaitingPerson?: false;
    }
  | {
      ok: true;
      siteName: string;
      siteDomain: string;
      collectSecret: string;
      awaitingPerson: true;
      /** What the person is being asked: to allow the site, or to renew the agent's permission. */
      awaiting?: "site" | "permission";
    }
  | { ok: false; error: "domain_mismatch"; codeDomain: string }
  | {
      ok: false;
      error:
        | "code_not_found"
        | "code_expired"
        | "code_already_used"
        | "grant_not_found"
        | "grant_revoked"
        | "grant_expired"
        | "choose_grant";
    };

/**
 * The agent has no active permission: the sign-in is held (approved, with the
 * secret the agent hands the site, but not collectable) and the person is asked
 * to renew the agent's permission. Renewing lets the site collect it; declining
 * refuses it (collectSignIn).
 */
async function holdForPermission(
  request: { id: string; partnerId: string; expiresAt: Date; partner: { name: string; domain: string | null } },
  agentId: string,
  grantId: string | null,
): Promise<ApproveOutcome> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId } });
  if (!agent || agent.revokedAt) return { ok: false, error: "grant_not_found" };
  const collectSecret = randomSecret();
  const claimed = await prisma.signInRequest.updateMany({
    where: { id: request.id, approvedAt: null },
    data: {
      approvedAt: new Date(),
      grantId,
      collectSecretHash: hashCode(collectSecret),
      expiresAt: new Date(Math.max(request.expiresAt.getTime(), Date.now() + AWAITING_PERSON_TTL_MS)),
    },
  });
  if (claimed.count === 0) return { ok: false, error: "code_already_used" };
  await askPersonForPermission(agent.userId, agentId, { partnerId: request.partnerId, signInRequestId: request.id, grantId });
  await prisma.auditLog.create({
    data: {
      userId: agent.userId,
      agentId,
      grantId,
      partnerId: request.partnerId,
      action: "sign_in_approved",
      result: "allowed",
      reason: "awaiting_permission",
      metadata: { signInId: request.id },
    },
  });
  return {
    ok: true,
    awaitingPerson: true,
    awaiting: "permission",
    collectSecret,
    siteName: request.partner.name,
    siteDomain: request.partner.domain!,
  };
}

/**
 * The agent approves a site's sign-in code through its own Assentry
 * connection. This is what ties the request to a person: whichever agent
 * approves it, with which of that agent's grants. An attempt refused is logged
 * for the person to see (a held one is logged as the held sign-in).
 */
export async function approveSignIn(
  agentId: string,
  rawCode: string,
  siteDomain: string,
  grantId?: string
): Promise<ApproveOutcome> {
  const outcome = await approve(agentId, rawCode, siteDomain, grantId);
  if (!outcome.ok) {
    const request = await prisma.signInRequest.findUnique({
      where: { codeHash: hashCode(normaliseCode(rawCode)) },
      select: { partnerId: true },
    });
    await logAgentAttempt(agentId, "sign_in", outcome.error, {
      partnerId: request?.partnerId ?? null,
      grantId: grantId ?? null,
      siteDomain: normaliseDomain(siteDomain) || siteDomain,
    });
  }
  return outcome;
}

async function approve(
  agentId: string,
  rawCode: string,
  siteDomain: string,
  grantId?: string
): Promise<ApproveOutcome> {
  const request = await prisma.signInRequest.findUnique({
    where: { codeHash: hashCode(normaliseCode(rawCode)) },
    include: { partner: true },
  });
  if (!request || request.partner.revokedAt || !request.partner.domain || !request.partner.domainVerifiedAt) {
    return { ok: false, error: "code_not_found" };
  }
  // The agent says which site it's on; the code must belong to that site's
  // verified domain. Stops a code shown on one site being approved for another.
  if (normaliseDomain(siteDomain) !== request.partner.domain) {
    return { ok: false, error: "domain_mismatch", codeDomain: request.partner.domain };
  }
  if (request.approvedAt) return { ok: false, error: "code_already_used" };
  if (request.expiresAt.getTime() < Date.now()) return { ok: false, error: "code_expired" };

  let grant;
  if (grantId) {
    grant = await prisma.grant.findFirst({ where: { id: grantId, agentId } });
    if (!grant) return { ok: false, error: "grant_not_found" };
  } else {
    const active = await prisma.grant.findMany({
      where: { agentId, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    if (active.length > 1) return { ok: false, error: "choose_grant" };
    // No active permission: hold this sign-in on the one that ended last (none if it
    // never had one) while the person is asked to renew it.
    grant =
      active[0] ??
      (await prisma.grant.findFirst({ where: { agentId }, orderBy: [{ expiresAt: "desc" }] }));
  }
  const grantActive = Boolean(grant && !grant.revokedAt && grant.expiresAt.getTime() > Date.now());
  if (!grantActive) {
    // Instead of failing, ask the person (in the app, then by ringing).
    return holdForPermission(request, agentId, grant?.id ?? null);
  }
  grant = grant!;

  // Approving is not enough to collect. The agent gets this secret back and
  // hands it to the site in the browser session it is driving; the site
  // presents it when collecting. An attacker who plants a real code in page
  // content can get it approved, but their browser never receives the
  // secret, so it can never redeem the sign-in.
  const collectSecret = randomSecret();

  // Conditional update so two agents racing for the same code can't both win.
  const claimed = await prisma.signInRequest.updateMany({
    where: { id: request.id, approvedAt: null },
    data: { approvedAt: new Date(), grantId: grant.id, collectSecretHash: hashCode(collectSecret) },
  });
  if (claimed.count === 0) return { ok: false, error: "code_already_used" };

  // The first time any of this person's agents signs in to this site, the
  // person allows it in the app; until then the site can't collect.
  const awaitingPerson = (await askPersonAboutSite(grant.userId, request.partnerId, agentId)) !== "allowed";
  if (awaitingPerson) {
    await prisma.signInRequest.update({
      where: { id: request.id },
      data: { expiresAt: new Date(Math.max(request.expiresAt.getTime(), Date.now() + AWAITING_PERSON_TTL_MS)) },
    });
  }

  await prisma.auditLog.create({
    data: {
      userId: grant.userId,
      agentId,
      grantId: grant.id,
      partnerId: request.partnerId,
      action: "sign_in_approved",
      result: "allowed",
      reason: awaitingPerson ? "awaiting_person" : "ok",
      metadata: { signInId: request.id },
    },
  });
  if (awaitingPerson) {
    return { ok: true, awaitingPerson: true, awaiting: "site", collectSecret, siteName: request.partner.name, siteDomain: request.partner.domain };
  }

  // Tell the agent what the site will get and what's missing; anything
  // missing becomes an in-app request to the person.
  const missing = await requestMissingDetails(request.partner, grant);
  const declared = await prisma.partnerField.findMany({ where: { partnerId: request.partnerId }, select: { key: true } });
  const sharedFields = declared.map((f) => f.key).filter((k) => !missing.some((m) => m.key === k));
  return { ok: true, siteName: request.partner.name, siteDomain: request.partner.domain, collectSecret, sharedFields, missing };
}

export type CollectOutcome =
  | { status: "pending"; expiresAt: Date; waitingFor?: "person" | "handoff" }
  | { status: "expired" | "not_found" | "already_collected" }
  | { status: "denied"; reason: "grant_revoked" | "grant_expired" | "agent_revoked" | "person_declined" }
  | { status: "approved"; credential: string; userId: string; agentId: string; expiresAt: Date };

/**
 * The site collects an approved request, once, with its own API key *and*
 * the secret the agent handed it in the browser session being signed in.
 * Without a matching secret the request stays pending, so a browser that
 * only planted a code waits forever and learns nothing.
 */
export async function collectSignIn(
  partnerId: string,
  requestId: string,
  collectSecret?: string
): Promise<CollectOutcome> {
  const request = await prisma.signInRequest.findFirst({
    where: { id: requestId, partnerId },
    include: { grant: { include: { agent: true } }, partner: true },
  });
  if (!request || !request.partner.domain || !request.partner.domainVerifiedAt) return { status: "not_found" };
  if (request.collectedAt) return { status: "already_collected" };
  if (!request.approvedAt) {
    return request.expiresAt.getTime() < Date.now()
      ? { status: "expired" }
      : { status: "pending", expiresAt: request.expiresAt };
  }
  // Approved, but this browser has not shown the secret the agent was given.
  // Treated as still pending, never as denied: a planted-code browser is told
  // nothing it could learn from.
  const expectedSecret = request.collectSecretHash;
  if (!expectedSecret || !collectSecret || !timingSafeEqualHex(hashCode(collectSecret), expectedSecret)) {
    return request.expiresAt.getTime() + COLLECT_GRACE_MS < Date.now()
      ? { status: "expired" }
      : { status: "pending", expiresAt: request.expiresAt, waitingFor: "handoff" };
  }

  // Held for a permission the person hasn't given yet (the agent never had one).
  if (!request.grant) {
    const asked = await prisma.permissionRequest.findFirst({ where: { signInRequestId: request.id } });
    if (asked?.declinedAt) return { status: "denied", reason: "person_declined" };
    return request.expiresAt.getTime() + COLLECT_GRACE_MS < Date.now()
      ? { status: "expired" }
      : { status: "pending", expiresAt: request.expiresAt, waitingFor: "person" };
  }

  const grant = request.grant;
  const deny = (reason: "grant_revoked" | "grant_expired" | "agent_revoked" | "person_declined") =>
    prisma.auditLog
      .create({
        data: {
          userId: grant.userId,
          agentId: grant.agentId,
          grantId: grant.id,
          partnerId,
          action: "sign_in_collected",
          result: "denied",
          reason,
          metadata: {},
        },
      })
      .then(() => ({ status: "denied" as const, reason }));
  if (grant.agent.revokedAt) return deny("agent_revoked");
  if (grant.revokedAt || grant.expiresAt.getTime() < Date.now()) {
    // The person is being asked to renew it: wait for them, unless they said no.
    const asked = await prisma.permissionRequest.findUnique({ where: { agentId: grant.agentId } });
    if (asked?.declinedAt && asked.declinedAt >= request.approvedAt) return deny("person_declined");
    if (asked && !asked.answeredAt && !asked.declinedAt) {
      return request.expiresAt.getTime() + COLLECT_GRACE_MS < Date.now()
        ? { status: "expired" }
        : { status: "pending", expiresAt: request.expiresAt, waitingFor: "person" };
    }
    return deny(grant.revokedAt ? "grant_revoked" : "grant_expired");
  }

  const site = await siteStatus(grant.userId, partnerId);
  if (site === "declined") return deny("person_declined");
  if (request.expiresAt.getTime() + COLLECT_GRACE_MS < Date.now()) return { status: "expired" };
  if (site !== "allowed") return { status: "pending", expiresAt: request.expiresAt, waitingFor: "person" };

  const claimed = await prisma.signInRequest.updateMany({
    where: { id: request.id, collectedAt: null },
    data: { collectedAt: new Date() },
  });
  if (claimed.count === 0) return { status: "already_collected" };

  // Bound to this site's domain, and to this sign-in so the person can end it on its own.
  const credential = await issueCredential(
    { grantId: grant.id, site: request.partner.domain, signInId: request.id },
    grant.expiresAt
  );
  await prisma.auditLog.create({
    data: {
      userId: grant.userId,
      agentId: grant.agentId,
      grantId: grant.id,
      partnerId,
      action: "sign_in_collected",
      result: "allowed",
      reason: "ok",
      metadata: {},
    },
  });

  return {
    status: "approved",
    credential,
    userId: pairwiseUserId(grant.userId, request.partner),
    agentId: pairwiseAgentId(grant.agentId, request.partner),
    expiresAt: grant.expiresAt,
  };
}
