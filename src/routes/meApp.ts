import crypto from "crypto";
import { Router } from "express";
import { z } from "zod";
import { RING_TONES } from "../lib/push";
import { prisma } from "../lib/prisma";
import { deleteFile, publicBaseUrl } from "../lib/profile";
import { activeRings, answerRing, RING_EVERY_CHOICES } from "../lib/reach";
import { passwordMatches } from "../lib/security";
import { contentMatchesType, storage } from "../lib/storage";
import { AuthedRequest, requireUser } from "../lib/userAuth";

// What only the Assentry app needs: the person's photo, where to reach this
// phone, and the person's rules for being reached. Mounted under /me.
export const meAppRouter = Router();
meAppRouter.use(requireUser);

// ---- Photo (shown in the Assentry app only, never shared with sites) ----

// Not a profile detail key (those can't start with "@"), so a photo can never
// be mistaken for, or shared as, a detail.
const AVATAR_KEY = "@avatar";
const AVATAR_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
const AVATAR_MAX_BYTES = 3 * 1024 * 1024;

meAppRouter.post("/avatar", async (req: AuthedRequest, res) => {
  const parsed = z
    .object({ contentType: z.enum(AVATAR_TYPES), size: z.number().int().positive().max(AVATAR_MAX_BYTES) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "photos must be JPEG, PNG or WebP, 3 MB or smaller" });
  const { contentType, size } = parsed.data;
  const storageKey = `${req.userId}/${crypto.randomUUID()}`;
  const file = await prisma.storedFile.create({
    data: { userId: req.userId!, fieldKey: AVATAR_KEY, filename: "photo", contentType, size, storageKey },
  });
  const upload = await storage.presignUpload(storageKey, contentType, size, publicBaseUrl(req));
  res.status(201).json({ fileId: file.id, upload });
});

meAppRouter.post("/avatar/:id/complete", async (req: AuthedRequest, res) => {
  const file = await prisma.storedFile.findFirst({
    where: { id: req.params.id, userId: req.userId!, fieldKey: AVATAR_KEY, completedAt: null },
  });
  if (!file) return res.status(404).json({ error: "upload not found" });
  const bytes = await storage.read(file.storageKey);
  if (!bytes || bytes.length !== file.size || !contentMatchesType(bytes, file.contentType)) {
    await deleteFile(file.id);
    return res.status(422).json({ error: "the photo didn't arrive intact, or isn't a JPEG, PNG or WebP image" });
  }
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  await prisma.storedFile.update({ where: { id: file.id }, data: { sha256, completedAt: new Date() } });
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId! }, select: { avatarFileId: true } });
  await prisma.user.update({ where: { id: req.userId! }, data: { avatarFileId: file.id } });
  if (user.avatarFileId) await deleteFile(user.avatarFileId);
  res.json({ avatar: file.id });
});

meAppRouter.delete("/avatar", async (req: AuthedRequest, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId! }, select: { avatarFileId: true } });
  await prisma.user.update({ where: { id: req.userId! }, data: { avatarFileId: null } });
  if (user.avatarFileId) await deleteFile(user.avatarFileId);
  res.json({ avatar: null });
});

meAppRouter.get("/avatar", async (req: AuthedRequest, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId! }, select: { avatarFileId: true } });
  const file = user.avatarFileId
    ? await prisma.storedFile.findFirst({ where: { id: user.avatarFileId, completedAt: { not: null } } })
    : null;
  const bytes = file ? await storage.read(file.storageKey) : null;
  if (!file || !bytes) return res.status(404).json({ error: "no photo" });
  res.setHeader("Content-Type", file.contentType);
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("ETag", `"${file.id}"`);
  res.send(bytes);
});

// ---- This phone: where to reach it ----

meAppRouter.put("/device", async (req: AuthedRequest, res) => {
  if (!req.appSessionId) return res.status(400).json({ error: "only the Assentry app can register a phone" });
  const parsed = z
    .object({
      platform: z.enum(["ios", "android"]),
      pushToken: z.string().min(10).max(4096).nullable().optional(),
      // Sent by earlier app builds, which rang through a call; still accepted, no longer used.
      voipToken: z.string().min(10).max(4096).nullable().optional(),
      liveStartToken: z.string().min(10).max(4096).nullable().optional(),
      liveQuiet: z.boolean().optional(),
      liveCardToken: z.string().min(10).max(4096).nullable().optional(),
      liveCardItemId: z.string().max(64).nullable().optional(),
      apnsEnv: z.enum(["sandbox", "production"]).optional(),
      timeZone: z.string().max(64).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid device" });
  const { timeZone, ...device } = parsed.data;
  if (timeZone && isTimeZone(timeZone)) {
    await prisma.user.update({ where: { id: req.userId! }, data: { timeZone } });
  }
  // A push address belongs to one phone; if it moved to this session (the
  // phone signed in again), the old session stops being reached through it.
  const tokens = [device.pushToken, device.voipToken].filter((t): t is string => Boolean(t));
  if (tokens.length) {
    await prisma.device.deleteMany({
      where: {
        appSessionId: { not: req.appSessionId },
        OR: [{ pushToken: { in: tokens } }, { voipToken: { in: tokens } }],
      },
    });
  }
  await prisma.device.upsert({
    where: { appSessionId: req.appSessionId },
    create: { ...device, userId: req.userId!, appSessionId: req.appSessionId },
    update: device,
  });
  res.json({ ok: true });
});

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ---- Reaching you: the person's rules ----

const minutes = z.number().int().min(0).max(24 * 60);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

meAppRouter.get("/reach", async (req: AuthedRequest, res) => {
  res.json(await reachView(req.userId!));
});

meAppRouter.put("/reach", async (req: AuthedRequest, res) => {
  const parsed = z
    .object({
      notifyAfter: minutes.optional(),
      urgentAfter: minutes.optional(),
      ring: z.boolean().optional(),
      ringEvery: z.number().int().refine((n) => (RING_EVERY_CHOICES as readonly number[]).includes(n)).optional(),
      ringTone: z.enum(RING_TONES).optional(),
      email: z.boolean().optional(),
      emailAfter: minutes.optional(),
      quietStart: clock.nullable().optional(),
      quietEnd: clock.nullable().optional(),
      activity: z.enum(["off", "important", "all"]).optional(),
      agents: z.array(z.object({ id: z.string(), mayRing: z.boolean().optional(), muted: z.boolean().optional() })).max(50).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid settings" });
  const d = parsed.data;
  const current = await prisma.user.findUniqueOrThrow({ where: { id: req.userId! } });
  // Each step comes after the one before it.
  const notifyAfter = d.notifyAfter ?? current.reachNotifyAfter;
  const urgentAfter = Math.max(d.urgentAfter ?? current.reachUrgentAfter, notifyAfter);
  const emailAfter = d.emailAfter ?? current.reachEmailAfter;
  const quietStart = d.quietStart === undefined ? current.reachQuietStart : d.quietStart;
  const quietEnd = d.quietEnd === undefined ? current.reachQuietEnd : d.quietEnd;
  if (Boolean(quietStart) !== Boolean(quietEnd)) return res.status(400).json({ error: "quiet hours need a start and an end" });
  await prisma.user.update({
    where: { id: req.userId! },
    data: {
      reachNotifyAfter: notifyAfter,
      reachUrgentAfter: urgentAfter,
      reachRing: d.ring ?? current.reachRing,
      reachRingEvery: d.ringEvery ?? current.reachRingEvery,
      reachRingTone: d.ringTone ?? current.reachRingTone,
      reachEmail: d.email ?? current.reachEmail,
      reachEmailAfter: emailAfter,
      reachQuietStart: quietStart,
      reachQuietEnd: quietEnd,
      activityNotices: d.activity ?? current.activityNotices,
      // Turning it on starts from now: the person is told what happens next,
      // not what already happened while it was off.
      ...(d.activity && d.activity !== current.activityNotices ? { activityToldUpTo: new Date(), activityToldAt: null } : {}),
    },
  });
  for (const a of d.agents ?? []) {
    await prisma.agent.updateMany({
      where: { id: a.id, userId: req.userId! },
      data: { ...(a.mayRing === undefined ? {} : { mayRing: a.mayRing }), ...(a.muted === undefined ? {} : { muted: a.muted }) },
    });
  }
  res.json(await reachView(req.userId!));
});

async function reachView(userId: string) {
  const [u, agents] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId } }),
    prisma.agent.findMany({
      where: { userId, revokedAt: null },
      select: { id: true, label: true, platform: true, mayRing: true, muted: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return {
    notifyAfter: u.reachNotifyAfter,
    urgentAfter: u.reachUrgentAfter,
    ring: u.reachRing,
    ringEvery: u.reachRingEvery,
    ringEveryChoices: RING_EVERY_CHOICES,
    ringTone: u.reachRingTone,
    email: u.reachEmail,
    emailAfter: u.reachEmailAfter,
    quietStart: u.reachQuietStart,
    quietEnd: u.reachQuietEnd,
    activity: u.activityNotices,
    timeZone: u.timeZone,
    agents,
  };
}

// ---- Rings the system started that are still waiting for the person ----
// The app shows its call screen for these when it's open. Nothing here can
// start a ring: only the system does that (lib/reach.ts).

meAppRouter.get("/rings", async (req: AuthedRequest, res) => {
  res.json({ rings: await activeRings(req.userId!) });
});

// The person answered or dismissed the call screen (what they decided is
// done through the usual endpoints, e.g. /me/sites/:id/allow).
meAppRouter.post("/rings/:id/answered", async (req: AuthedRequest, res) => {
  const ok = await answerRing(req.userId!, req.params.id);
  if (!ok) return res.status(404).json({ error: "ring not found" });
  res.json({ ok: true });
});

// Deleting the account: the person, everything they saved, their agents and
// permissions, and their activity. Asks for the password, so a phone left
// unlocked can't do it. Sites keep only what they were already given.
meAppRouter.delete("/", async (req: AuthedRequest, res) => {
  const parsed = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "enter your password to delete your account" });
  const user = await prisma.user.findUnique({ where: { id: req.userId! } });
  if (!user) return res.status(401).json({ error: "signed out" });
  if (!(await passwordMatches(user.passwordHash, parsed.data.password))) {
    return res.status(403).json({ error: "that password isn't right" });
  }

  const userId = user.id;
  const agentIds = (await prisma.agent.findMany({ where: { userId }, select: { id: true } })).map((a) => a.id);
  const grantIds = (await prisma.grant.findMany({ where: { userId }, select: { id: true } })).map((g) => g.id);
  const files = await prisma.storedFile.findMany({ where: { userId }, select: { storageKey: true } });

  await prisma.$transaction([
    prisma.auditLog.deleteMany({ where: { userId } }),
    // Entries kept elsewhere (a site's own records) no longer point at them.
    prisma.auditLog.updateMany({
      where: { OR: [{ agentId: { in: agentIds } }, { grantId: { in: grantIds } }] },
      data: { agentId: null, grantId: null },
    }),
    prisma.signInRequest.deleteMany({ where: { grantId: { in: grantIds } } }),
    prisma.oAuthAuthorizationCode.deleteMany({ where: { userId } }),
    prisma.grant.deleteMany({ where: { userId } }),
    prisma.siteApproval.deleteMany({ where: { userId } }),
    prisma.profileValue.deleteMany({ where: { userId } }),
    prisma.agent.deleteMany({ where: { userId } }),
    // The rest (details, files' records, phones, sessions) goes with the person.
    prisma.user.delete({ where: { id: userId } }),
  ]);
  // The files themselves, after the records are gone.
  await Promise.all(files.map((f) => storage.remove(f.storageKey).catch(() => {})));
  res.json({ ok: true });
});
