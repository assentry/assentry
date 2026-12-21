import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import {
  clearLoginFailures,
  clientIp,
  loginAllowed,
  passwordMatches,
  recordLoginFailure,
  signupAllowed,
  TOO_MANY_ATTEMPTS,
  TOO_MANY_SIGNUPS,
} from "../lib/security";
import { endAllAppSessions, endAppSession, refreshAppSession, startAppSession } from "../lib/appSessions";
import { AuthedRequest, requireUser, signUserSession } from "../lib/userAuth";

export const authRouter = Router();

/** What the apps show about the signed-in person. `avatar` changes whenever the photo does. */
export function personView(user: { id: string; email: string; name: string | null; avatarFileId?: string | null }) {
  return { id: user.id, email: user.email, name: user.name, avatar: user.avatarFileId ?? null };
}

// The Assentry app says which phone it is, so the person can tell their signed-in phones apart.
const appDeviceSchema = z.object({
  deviceName: z.string().max(80).optional(),
  platform: z.enum(["ios", "android"]).optional(),
});

const credentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().optional(),
});

async function signUp(req: import("express").Request, res: import("express").Response, app: boolean) {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { email, password, name } = parsed.data;
  if (!(await signupAllowed(clientIp(req)))) return res.status(429).json({ error: TOO_MANY_SIGNUPS });

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return res.status(409).json({ error: "email already registered" });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({ data: { email, passwordHash, name } }).catch((err) => {
    if ((err as { code?: string }).code === "P2002") return null;
    throw err;
  });
  if (!user) return res.status(409).json({ error: "email already registered" });

  if (app) {
    const tokens = await startAppSession(user, appDeviceSchema.parse(req.body));
    return res.status(201).json({ ...tokens, user: personView(user) });
  }
  const token = signUserSession(user.id, user.sessionVersion);
  res.status(201).json({
    token,
    user: { id: user.id, email: user.email, name: user.name },
  });
}

authRouter.post("/signup", (req, res) => signUp(req, res, false));

async function logIn(req: import("express").Request, res: import("express").Response, app: boolean) {
  const parsed = credentialsSchema
    .pick({ email: true, password: true })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { email, password } = parsed.data;
  const ip = clientIp(req);
  if (!(await loginAllowed(email, ip))) return res.status(429).json({ error: TOO_MANY_ATTEMPTS });

  const user = await prisma.user.findUnique({ where: { email } });
  if (!(await passwordMatches(user?.passwordHash, password)) || !user) {
    await recordLoginFailure(email, ip);
    return res.status(401).json({ error: "invalid email or password" });
  }
  await clearLoginFailures(email);

  if (app) {
    const tokens = await startAppSession(user, appDeviceSchema.parse(req.body));
    return res.json({ ...tokens, user: personView(user) });
  }
  const token = signUserSession(user.id, user.sessionVersion);
  res.json({ token, user: { id: user.id, email: user.email, name: user.name } });
}

authRouter.post("/login", (req, res) => logIn(req, res, false));

// The Assentry app: the same sign up and log in, but the app stays signed in
// (lib/appSessions.ts) instead of the session lapsing after a week.
const appDeviceOk = (req: import("express").Request) => appDeviceSchema.safeParse(req.body).success;
authRouter.post("/app/signup", (req, res) =>
  appDeviceOk(req) ? signUp(req, res, true) : res.status(400).json({ error: "invalid device" }),
);
authRouter.post("/app/login", (req, res) =>
  appDeviceOk(req) ? logIn(req, res, true) : res.status(400).json({ error: "invalid device" }),
);

authRouter.post("/app/refresh", async (req, res) => {
  const parsed = z.object({ refreshToken: z.string().min(10).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid request" });
  const tokens = await refreshAppSession(parsed.data.refreshToken);
  if (!tokens) return res.status(401).json({ error: "signed out" });
  res.json(tokens);
});

// Signs this phone out. Its session ends and it is no longer reached.
authRouter.post("/app/logout", requireUser, async (req: AuthedRequest, res) => {
  if (req.appSessionId) await endAppSession(req.appSessionId);
  res.json({ ok: true });
});

// Lets the frontend restore a session from a stored token alone, without
// re-sending credentials.
authRouter.get("/me", requireUser, async (req: AuthedRequest, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId! } });
  if (!user) return res.status(401).json({ error: "user not found" });
  res.json({ user: personView(user) });
});

// Ends every session this person has, on every device, including this one.
authRouter.post("/logout-everywhere", requireUser, async (req: AuthedRequest, res) => {
  await prisma.user.update({ where: { id: req.userId! }, data: { sessionVersion: { increment: 1 } } });
  await endAllAppSessions(req.userId!);
  await prisma.auditLog.create({
    data: { userId: req.userId!, action: "logged_out_everywhere", result: "allowed", reason: "user_requested", metadata: {} },
  });
  res.json({ ok: true });
});
