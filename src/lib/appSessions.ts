import jwt from "jsonwebtoken";
import { sessionKeys } from "./keys";
import { prisma } from "./prisma";
import { generateSecret, hashSecret } from "./secrets";
import type { UserSession } from "./userAuth";

// The Assentry app keeps people signed in. It holds a long-lived refresh
// token (we store only its hash) and swaps it for a short access token
// whenever it needs one. Every swap replaces the refresh token. The one
// before keeps working for a short grace period, so a request retried on a
// bad connection can't sign anyone out; using it after that means it was
// copied, so the session ends.

export const ACCESS_TTL_SECONDS = 60 * 60;
const GRACE_MS = 2 * 60 * 1000;
// A phone that hasn't opened the app for a year has to log in again.
const IDLE_LIMIT_MS = 365 * 24 * 60 * 60 * 1000;

export interface AppTokens {
  token: string;
  refreshToken: string;
  expiresIn: number;
}

function accessToken(userId: string, sessionVersion: number, sessionId: string): string {
  return jwt.sign({ sub: userId, v: sessionVersion, sid: sessionId } satisfies UserSession, sessionKeys.user, {
    expiresIn: ACCESS_TTL_SECONDS,
  });
}

export async function startAppSession(
  user: { id: string; sessionVersion: number },
  device: { deviceName?: string; platform?: string },
): Promise<AppTokens> {
  const refreshToken = generateSecret("asr");
  const session = await prisma.appSession.create({
    data: {
      userId: user.id,
      refreshHash: hashSecret(refreshToken),
      sessionVersion: user.sessionVersion,
      deviceName: device.deviceName?.slice(0, 80),
      platform: device.platform,
    },
  });
  return { token: accessToken(user.id, user.sessionVersion, session.id), refreshToken, expiresIn: ACCESS_TTL_SECONDS };
}

/** Swaps a refresh token for new tokens, or null when the session has ended. */
export async function refreshAppSession(refreshToken: string): Promise<AppTokens | null> {
  const hash = hashSecret(refreshToken);
  const session = await prisma.appSession.findFirst({
    where: { OR: [{ refreshHash: hash }, { previousHash: hash }] },
    include: { user: { select: { sessionVersion: true } } },
  });
  if (!session || session.revokedAt) return null;

  const now = Date.now();
  const ended = (reason: string) =>
    prisma.appSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } }).then(async () => {
      await prisma.device.deleteMany({ where: { appSessionId: session.id } });
      await prisma.auditLog.create({
        data: { userId: session.userId, action: "app_session_ended", result: "denied", reason, metadata: { deviceName: session.deviceName } },
      });
      return null;
    });

  if (session.previousHash === hash) {
    const withinGrace = session.rotatedAt && now - session.rotatedAt.getTime() < GRACE_MS;
    if (!withinGrace) return ended("refresh_token_reused");
  }
  if (session.sessionVersion !== session.user.sessionVersion) return ended("logged_out_everywhere");
  if (now - session.lastUsedAt.getTime() > IDLE_LIMIT_MS) return ended("unused_for_a_year");

  const next = generateSecret("asr");
  const rotated = await prisma.appSession.updateMany({
    // Only if nothing else rotated it meanwhile; otherwise the loser gets the session's current state.
    where: { id: session.id, refreshHash: session.refreshHash },
    data: {
      refreshHash: hashSecret(next),
      previousHash: session.refreshHash,
      rotatedAt: new Date(),
      lastUsedAt: new Date(),
    },
  });
  if (rotated.count === 0) return null;
  return { token: accessToken(session.userId, session.sessionVersion, session.id), refreshToken: next, expiresIn: ACCESS_TTL_SECONDS };
}

/** Signs one app out: its session ends and the phone stops being reached. */
export async function endAppSession(sessionId: string): Promise<void> {
  await prisma.device.deleteMany({ where: { appSessionId: sessionId } });
  await prisma.appSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** "Log out everywhere": every app session ends and no phone is reached any more. */
export async function endAllAppSessions(userId: string): Promise<void> {
  await prisma.device.deleteMany({ where: { userId } });
  await prisma.appSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}
