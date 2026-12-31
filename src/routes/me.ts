import crypto from "crypto";
import { Router } from "express";
import { z } from "zod";
import { FIELD_TYPES, GENERIC_FILE_RULES, personKey, STANDARD_FIELDS, TYPE_FORMATS, type FieldDef, type FileValue } from "../lib/fields";
import { confirmEmailVerification, sharedEmailStatus, startEmailVerification } from "../lib/emailVerification";
import { EmailNotConfiguredError, EmailSendError } from "../lib/mailer";
import { declinePermissionRequest } from "../lib/permissionRequest";
import { ASK_EXPIRED_ERROR, ASK_TTL_MS, askExpired } from "../lib/askWindow";
import { prisma } from "../lib/prisma";
import {
  deleteFile,
  fieldDefFor,
  keyKind,
  partnerFieldDef,
  publicBaseUrl,
  removeValue,
  requestMissingDetails,
  resolveRequests,
  setValue,
} from "../lib/profile";
import { contentMatchesType, storage } from "../lib/storage";
import { sendFile } from "./files";
import { AuthedRequest, requireUser } from "../lib/userAuth";

// The signed-in person's own profile: details they declare about themselves.
// Assentry checks the format, not the truth. Websites only ever see what
// lib/profile.ts releaseFor allows, through /profile.
export const meRouter = Router();
meRouter.use(requireUser);

// ---- Profile ----

function describe(def: FieldDef) {
  return {
    key: def.key,
    label: def.label,
    type: def.type,
    group: def.group,
    options: def.options?.length ? def.options : undefined,
    format: TYPE_FORMATS[def.type],
    file: def.type === "file" ? def.file : undefined,
  };
}

meRouter.get("/profile", async (req: AuthedRequest, res) => {
  const userId = req.userId!;
  const [user, values, custom, requests] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { agentAutoFill: true } }),
    prisma.profileValue.findMany({ where: { userId } }),
    prisma.userField.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.fieldRequest.findMany({
      where: { userId },
      include: { partner: { select: { id: true, name: true, domain: true } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  if (!user) return res.status(401).json({ error: "user not found" });

  // Site details: the site's own custom details the person has been asked for
  // (or has filled in), so they stay editable after the request is resolved.
  const siteDetails = [];
  for (const r of requests.filter((r) => keyKind(r.key) === "site")) {
    const def = await fieldDefFor(userId, r.key);
    if (def) siteDetails.push({ ...describe(def), site: r.partner, required: r.required });
  }

  res.json({
    standard: STANDARD_FIELDS.map(describe),
    custom: custom.map((f) => describe({ key: f.key, label: f.label, type: f.type as FieldDef["type"], options: f.options, file: GENERIC_FILE_RULES })),
    siteDetails,
    requests: await openRequests(userId),
    values: Object.fromEntries(
      values.map((v) => [v.key, { value: v.value, source: v.source, status: v.status, updatedAt: v.updatedAt }])
    ),
    settings: { agentAutoFill: user.agentAutoFill },
    emailVerification: await sharedEmailStatus(userId),
  });
});

// ---- Proving the shared email address is the person's own ----

meRouter.post("/email-verification/start", async (req: AuthedRequest, res) => {
  try {
    const outcome = await startEmailVerification(req.userId!);
    if (!outcome.ok) {
      const status = outcome.error === "too_many_requests" ? 429 : outcome.error === "already_verified" ? 409 : 400;
      return res.status(status).json({ error: outcome.error });
    }
    res.json({ sentTo: outcome.email, expiresAt: outcome.expiresAt });
  } catch (err) {
    if (err instanceof EmailNotConfiguredError || err instanceof EmailSendError) {
      return res.status(503).json({ error: "couldn't send the email; try again shortly" });
    }
    throw err;
  }
});

meRouter.post("/email-verification/confirm", async (req: AuthedRequest, res) => {
  const outcome = await confirmEmailVerification(req.userId!, req.body?.code);
  if (!outcome.ok) {
    const status = outcome.error === "too_many_attempts" ? 429 : 400;
    return res.status(status).json({ error: outcome.error });
  }
  res.json({ verified: true, email: outcome.email });
});

/** Open site requests, for the notice list and badge. */
async function openRequests(userId: string) {
  const rows = await prisma.fieldRequest.findMany({
    where: { userId, resolvedAt: null, requestedAt: { gte: new Date(Date.now() - ASK_TTL_MS) } },
    include: { partner: { select: { id: true, name: true, domain: true } } },
    orderBy: { createdAt: "desc" },
  });
  const out = [];
  for (const r of rows) {
    const def = await fieldDefFor(userId, r.key);
    if (!def) continue;
    const value = await prisma.profileValue.findUnique({ where: { userId_key: { userId, key: r.key } } });
    out.push({
      id: r.id,
      key: r.key,
      label: def.label,
      type: def.type,
      required: r.required,
      site: r.partner,
      // "fill": nothing entered yet; "share": filled in, just needs the OK to share with this site;
      // "approve": filled in but the person hasn't approved sharing it at all.
      action: value?.status === "confirmed" ? "share" : value?.status === "held" ? "approve" : "fill",
      createdAt: r.createdAt,
    });
  }
  return out;
}

/** Agents waiting on the person for a permission (it ran out, was revoked, or never set up). */
async function openPermissionRequests(userId: string) {
  const rows = await prisma.permissionRequest.findMany({
    where: {
      userId,
      answeredAt: null,
      declinedAt: null,
      requestedAt: { gte: new Date(Date.now() - ASK_TTL_MS) },
      agent: { revokedAt: null },
    },
    include: {
      agent: { select: { id: true, label: true, platform: true } },
      partner: { select: { name: true, domain: true } },
    },
    orderBy: { requestedAt: "desc" },
  });
  const latest = await prisma.grant.findMany({
    where: { agentId: { in: rows.map((r) => r.agentId) } },
    orderBy: { expiresAt: "desc" },
  });
  return rows.map((r) => {
    // The permission to renew: the one that ended last (none if it never had one).
    const grant = latest.find((g) => g.agentId === r.agentId) ?? null;
    return {
      id: r.id,
      agent: r.agent,
      site: r.partner ? { name: r.partner.name, domain: r.partner.domain } : null,
      grant,
      requestedAt: r.requestedAt,
    };
  });
}

meRouter.get("/notices", async (req: AuthedRequest, res) => {
  const [requests, suggestions, sites, permissions] = await Promise.all([
    openRequests(req.userId!),
    prisma.profileValue.count({ where: { userId: req.userId!, status: "suggested" } }),
    prisma.siteApproval.count({
      where: { userId: req.userId!, allowedAt: null, declinedAt: null, requestedAt: { gte: new Date(Date.now() - ASK_TTL_MS) } },
    }),
    openPermissionRequests(req.userId!),
  ]);
  // `count` is for the Profile badge; `sites` for the Activity badge; `permissions`
  // are agents waiting for the person to renew (or set up) their permission.
  res.json({ requests, suggestions, count: requests.length + suggestions, sites, permissions });
});

/** "Not now" on a permission request: the sign-in it held is refused, and the agent told. */
meRouter.post("/permission-requests/:id/decline", async (req: AuthedRequest, res) => {
  const row = await prisma.permissionRequest.findFirst({
    where: { id: req.params.id, userId: req.userId!, answeredAt: null, declinedAt: null },
    select: { requestedAt: true },
  });
  if (row && askExpired(row.requestedAt)) {
    return res.status(409).json({ error: ASK_EXPIRED_ERROR });
  }
  const ok = await declinePermissionRequest(req.userId!, req.params.id);
  if (!ok) return res.status(404).json({ error: "nothing waiting" });
  res.json({ ok: true });
});

meRouter.put("/profile/values/:key", async (req: AuthedRequest, res) => {
  const approved = typeof req.body?.approved === "boolean" ? req.body.approved : undefined;
  const result = await setValue(req.userId!, req.params.key, req.body?.value, { source: "person", approved });
  if (!result.ok) return res.status(result.status ?? 400).json({ error: result.error });
  const value = await prisma.profileValue.findUnique({ where: { userId_key: { userId: req.userId!, key: req.params.key } } });
  res.json({ value: value?.value });
});

meRouter.delete("/profile/values/:key", async (req: AuthedRequest, res) => {
  await removeValue(req.userId!, req.params.key);
  res.json({ ok: true });
});

/** Accept a value an agent suggested (it becomes the person's own, confirmed). */
meRouter.post("/profile/values/:key/confirm", async (req: AuthedRequest, res) => {
  const updated = await prisma.profileValue.updateMany({
    where: { userId: req.userId!, key: req.params.key, status: "suggested" },
    data: { status: "confirmed" },
  });
  if (updated.count === 0) return res.status(404).json({ error: "no suggestion to confirm" });
  await resolveRequests(req.userId!, req.params.key);
  res.json({ ok: true });
});

/**
 * The Approved / Not approved switch. Approved values can be shared with sites
 * the person allows; not approved ones are kept but never shared. Approving
 * one is consent for the sites waiting on it, as filling it in would be.
 */
meRouter.post("/profile/values/:key/approval", async (req: AuthedRequest, res) => {
  const parsed = z.object({ approved: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "say whether it's approved" });
  const value = await prisma.profileValue.findUnique({ where: { userId_key: { userId: req.userId!, key: req.params.key } } });
  if (!value) return res.status(404).json({ error: "nothing saved for this detail" });
  const status = parsed.data.approved ? "confirmed" : "held";
  if (value.status !== status) {
    await prisma.profileValue.update({ where: { id: value.id }, data: { status } });
    if (status === "confirmed") await resolveRequests(req.userId!, req.params.key);
  }
  res.json({ approved: parsed.data.approved });
});

/** "Share" on a request for a detail already filled in: consent for that one site. */
meRouter.post("/requests/:id/share", async (req: AuthedRequest, res) => {
  const r = await prisma.fieldRequest.findFirst({ where: { id: req.params.id, userId: req.userId! } });
  if (!r) return res.status(404).json({ error: "request not found" });
  if (!r.resolvedAt && askExpired(r.requestedAt)) {
    return res.status(409).json({ error: ASK_EXPIRED_ERROR });
  }
  const value = await prisma.profileValue.findUnique({ where: { userId_key: { userId: req.userId!, key: r.key } } });
  if (value?.status !== "confirmed") return res.status(409).json({ error: "fill it in first" });
  await prisma.fieldRequest.update({ where: { id: r.id }, data: { resolvedAt: new Date() } });
  res.json({ ok: true });
});

meRouter.post("/requests/:id/dismiss", async (req: AuthedRequest, res) => {
  await prisma.fieldRequest.deleteMany({ where: { id: req.params.id, userId: req.userId! } });
  res.json({ ok: true });
});

// The person's own details (label + type). Private to them.
const customFieldSchema = z.object({
  label: z.string().trim().min(1).max(60),
  type: z.enum(FIELD_TYPES),
  options: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
});

meRouter.post("/fields", async (req: AuthedRequest, res) => {
  const parsed = customFieldSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "give the detail a name and a type" });
  const { label, type, options } = parsed.data;
  if (type === "choice" && !options?.length) return res.status(400).json({ error: "list the options to choose from" });

  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "detail";
  let key = personKey(/^[a-z]/.test(base) ? base : `d_${base}`);
  for (let i = 2; await prisma.userField.findUnique({ where: { userId_key: { userId: req.userId!, key } } }); i++) {
    key = personKey(`${base}_${i}`);
  }
  const field = await prisma.userField.create({
    data: { userId: req.userId!, key, label, type, options: type === "choice" ? options ?? [] : [] },
  });
  res.status(201).json({ field });
});

meRouter.delete("/fields/:key", async (req: AuthedRequest, res) => {
  if (keyKind(req.params.key) !== "person") return res.status(400).json({ error: "only your own details can be removed" });
  await removeValue(req.userId!, req.params.key);
  await prisma.userField.deleteMany({ where: { userId: req.userId!, key: req.params.key } });
  res.json({ ok: true });
});

meRouter.put("/settings", async (req: AuthedRequest, res) => {
  const parsed = z.object({ agentAutoFill: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid settings" });
  await prisma.user.update({ where: { id: req.userId! }, data: parsed.data });
  res.json({ settings: parsed.data });
});

// ---- Files ----
// 1. POST /me/files with the detail and file facts: Assentry checks the kind
//    and size and returns a one-time upload URL.
// 2. The browser uploads straight to storage.
// 3. POST /me/files/:id/complete: Assentry checks the bytes really are that
//    kind, fingerprints them, and makes the file the detail's value.

const startUploadSchema = z.object({
  fieldKey: z.string().min(1),
  filename: z.string().trim().min(1).max(200),
  contentType: z.string().min(1).max(120),
  size: z.number().int().positive(),
});

meRouter.post("/files", async (req: AuthedRequest, res) => {
  const parsed = startUploadSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid upload" });
  const { fieldKey, filename, contentType, size } = parsed.data;
  const def = await fieldDefFor(req.userId!, fieldKey);
  if (!def || def.type !== "file") return res.status(400).json({ error: "this detail doesn't take a file" });
  const rules = def.file ?? GENERIC_FILE_RULES;
  if (!rules.contentTypes.includes(contentType)) return res.status(400).json({ error: "that kind of file isn't accepted here" });
  if (size > rules.maxBytes) return res.status(400).json({ error: `files must be ${rules.maxBytes / 1024 / 1024} MB or smaller` });

  const storageKey = `${req.userId}/${crypto.randomUUID()}`;
  const file = await prisma.storedFile.create({
    data: { userId: req.userId!, fieldKey, filename: filename.replace(/[\r\n"]/g, ""), contentType, size, storageKey },
  });
  const upload = await storage.presignUpload(storageKey, contentType, size, publicBaseUrl(req));
  res.status(201).json({ fileId: file.id, upload });
});

meRouter.post("/files/:id/complete", async (req: AuthedRequest, res) => {
  const file = await prisma.storedFile.findFirst({ where: { id: req.params.id, userId: req.userId!, completedAt: null } });
  if (!file) return res.status(404).json({ error: "upload not found" });
  const bytes = await storage.read(file.storageKey);
  if (!bytes || bytes.length !== file.size || !contentMatchesType(bytes, file.contentType)) {
    await deleteFile(file.id);
    return res.status(422).json({ error: "the file didn't arrive intact, or isn't the kind of file it claims to be" });
  }
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  await prisma.storedFile.update({ where: { id: file.id }, data: { sha256, completedAt: new Date() } });

  // Replace whatever file this detail had before. Only a first file shares
  // it with sites that asked; replacing one shares nothing new.
  const previous = await prisma.profileValue.findUnique({ where: { userId_key: { userId: req.userId!, key: file.fieldKey } } });
  await removeValue(req.userId!, file.fieldKey);
  const value: FileValue = { fileId: file.id, filename: file.filename, contentType: file.contentType, size: file.size, sha256 };
  // A new file starts not approved; a replacement keeps the detail's approval.
  const status = previous?.status === "confirmed" ? "confirmed" : "held";
  await prisma.profileValue.create({ data: { userId: req.userId!, key: file.fieldKey, value: value as object, status } });
  if (status === "confirmed" && previous?.status !== "confirmed") await resolveRequests(req.userId!, file.fieldKey);
  res.json({ value });
});

/** The person downloading their own file (e.g. to check it). */
meRouter.get("/files/:id", async (req: AuthedRequest, res) => {
  const file = await prisma.storedFile.findFirst({ where: { id: req.params.id, userId: req.userId!, completedAt: { not: null } } });
  if (!file) return res.status(404).json({ error: "file not found" });
  const bytes = await storage.read(file.storageKey);
  if (!bytes) return res.status(404).json({ error: "file not found" });
  sendFile(res, file, bytes);
});

// The person's browser-agent sign-ins: which agent signed in to which site,
// when, and whether it's still active. Ending one stops the credential
// issued for it (it carries the sign-in's id) without touching the grant.
meRouter.get("/sign-ins", async (req: AuthedRequest, res) => {
  const rows = await prisma.signInRequest.findMany({
    where: { grant: { userId: req.userId! }, collectedAt: { not: null } },
    include: {
      partner: { select: { name: true, domain: true } },
      grant: { select: { id: true, revokedAt: true, expiresAt: true, agent: { select: { id: true, label: true, platform: true, revokedAt: true } } } },
    },
    orderBy: { collectedAt: "desc" },
    take: 100,
  });
  const now = Date.now();
  res.json({
    signIns: rows.map((r) => ({
      id: r.id,
      site: { name: r.partner.name, domain: r.partner.domain },
      agent: { id: r.grant!.agent.id, label: r.grant!.agent.label, platform: r.grant!.agent.platform },
      signedInAt: r.collectedAt,
      endedAt: r.endedAt,
      active:
        !r.endedAt &&
        !r.grant!.revokedAt &&
        !r.grant!.agent.revokedAt &&
        r.grant!.expiresAt.getTime() > now,
    })),
  });
});

meRouter.post("/sign-ins/:id/end", async (req: AuthedRequest, res) => {
  const signIn = await prisma.signInRequest.findFirst({
    where: { id: req.params.id, grant: { userId: req.userId! } },
    include: { grant: true },
  });
  if (!signIn || !signIn.grant) return res.status(404).json({ error: "sign-in not found" });
  if (!signIn.endedAt) {
    await prisma.signInRequest.update({ where: { id: signIn.id }, data: { endedAt: new Date() } });
    await prisma.auditLog.create({
      data: {
        userId: req.userId!,
        agentId: signIn.grant.agentId,
        grantId: signIn.grant.id,
        partnerId: signIn.partnerId,
        action: "sign_in_ended",
        result: "allowed",
        reason: "user_requested",
        metadata: { signInId: signIn.id },
      },
    });
  }
  res.json({ ok: true });
});

// ---- Sites ----
// Each site the person's agents want to sign in to, allowed once by the
// person (see lib/siteApproval.ts).

meRouter.get("/sites", async (req: AuthedRequest, res) => {
  const rows = await prisma.siteApproval.findMany({
    where: { userId: req.userId! },
    include: { partner: { select: { name: true, domain: true, revokedAt: true, fields: true } } },
    orderBy: { requestedAt: "desc" },
  });
  const agentIds = rows.map((r) => r.agentId).filter((id): id is string => Boolean(id));
  const agents = await prisma.agent.findMany({
    where: { id: { in: agentIds }, userId: req.userId! },
    select: { id: true, label: true, platform: true },
  });
  const describeSite = (r: (typeof rows)[number]) => ({
    id: r.id,
    site: { name: r.partner.name, domain: r.partner.domain },
    agent: agents.find((a) => a.id === r.agentId) ?? null,
    asksFor: r.partner.fields.map((f) => {
      const def = partnerFieldDef(f);
      return { label: def.label, required: f.required };
    }),
    requestedAt: r.requestedAt,
    allowedAt: r.allowedAt,
  });
  res.json({
    // Only what the person can still answer. One that ran out keeps its place
    // in the history, where the agent's attempt reads "unanswered".
    pending: rows
      .filter((r) => !r.allowedAt && !r.declinedAt && !r.partner.revokedAt && !askExpired(r.requestedAt))
      .map(describeSite),
    allowed: rows.filter((r) => r.allowedAt).map(describeSite),
  });
});

async function ownSite(req: AuthedRequest) {
  return prisma.siteApproval.findFirst({ where: { id: req.params.id, userId: req.userId! }, include: { partner: true } });
}

meRouter.post("/sites/:id/allow", async (req: AuthedRequest, res) => {
  const row = await ownSite(req);
  if (!row) return res.status(404).json({ error: "site not found" });
  // Too late: the sign-in this was asked for is dead, so allowing now would
  // grant lasting trust from an ask the person can no longer see the shape of.
  // The agent raises a fresh one when it tries again.
  if (!row.allowedAt && !row.declinedAt && askExpired(row.requestedAt)) {
    return res.status(409).json({ error: ASK_EXPIRED_ERROR });
  }
  if (!row.allowedAt) {
    await prisma.siteApproval.update({ where: { id: row.id }, data: { allowedAt: new Date(), declinedAt: null } });
    await prisma.auditLog.create({
      data: { userId: req.userId!, partnerId: row.partnerId, action: "site_allowed", result: "allowed", reason: "user_requested", metadata: {} },
    });
    // Now that the site may sign in, ask the person for anything it needs that's missing.
    const waiting = await prisma.signInRequest.findFirst({
      where: { partnerId: row.partnerId, grant: { userId: req.userId! }, collectedAt: null, approvedAt: { not: null } },
      include: { grant: true },
      orderBy: { approvedAt: "desc" },
    });
    if (waiting?.grant) await requestMissingDetails(row.partner, waiting.grant);
  }
  res.json({ ok: true });
});

meRouter.post("/sites/:id/decline", async (req: AuthedRequest, res) => {
  const row = await ownSite(req);
  if (!row) return res.status(404).json({ error: "site not found" });
  if (row.allowedAt) return res.status(409).json({ error: "already allowed; remove it instead" });
  // Declining a dead ask is refused for the same reason as allowing one: it is
  // an answer to a question that is no longer being put.
  if (!row.declinedAt && askExpired(row.requestedAt)) {
    return res.status(409).json({ error: ASK_EXPIRED_ERROR });
  }
  await prisma.siteApproval.update({ where: { id: row.id }, data: { declinedAt: new Date() } });
  await prisma.auditLog.create({
    data: { userId: req.userId!, partnerId: row.partnerId, action: "site_declined", result: "denied", reason: "user_requested", metadata: {} },
  });
  res.json({ ok: true });
});

// Removing a site ends every sign-in there and stops every credential for
// it at once; the person is asked again if an agent goes back.
meRouter.post("/sites/:id/remove", async (req: AuthedRequest, res) => {
  const row = await ownSite(req);
  if (!row) return res.status(404).json({ error: "site not found" });
  await prisma.$transaction([
    prisma.signInRequest.updateMany({
      where: { partnerId: row.partnerId, grant: { userId: req.userId! }, collectedAt: { not: null }, endedAt: null },
      data: { endedAt: new Date() },
    }),
    prisma.siteApproval.delete({ where: { id: row.id } }),
    prisma.auditLog.create({
      data: { userId: req.userId!, partnerId: row.partnerId, action: "site_removed", result: "allowed", reason: "user_requested", metadata: {} },
    }),
  ]);
  res.json({ ok: true });
});
