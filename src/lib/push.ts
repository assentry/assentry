import fs from "fs";
import http2 from "http2";
import jwt from "jsonwebtoken";
import { prisma } from "./prisma";

// Push to the Assentry app.
// - iPhone: Apple's push service directly. Notifications are alerts; a ring
//   is a time-sensitive alert with the app's ringing sound, which opens the
//   full-screen request when tapped (no call screen: Assentry isn't a phone app).
//   Needs APNS_KEY (the .p8 key's contents), APNS_KEY_ID and APNS_TEAM_ID;
//   APNS_BUNDLE_ID defaults to io.assentry.app.
// - Android: Firebase Cloud Messaging. Needs FCM_SERVICE_ACCOUNT (the
//   service account JSON) or FCM_SERVICE_ACCOUNT_FILE (a path to it).
// Without them, outside production, pushes are logged instead of sent.

export interface PushMessage {
  /** The Nudge id; for rings, also the call's id on the phone. */
  id: string;
  kind: string;
  itemId: string;
  title: string;
  body: string;
  agentName: string | null;
  /** A sign-in's lock screen card, when there is one to put up. */
  card?: LiveCard;
  /** The person lets this one ring: the card arrives with the ringtone. */
  ring?: boolean;
  /** The tone the person chose; chime unless they changed it. */
  tone?: string;
  /** An earlier step already reached them, so their card is already up. */
  cardShown?: boolean;
}

/** The fields of the app's WaitingAttributes.ContentState that only the service knows. */
export interface LiveCard {
  agent: string;
  agentShort: string;
  site: string;
  domain: string;
  headline: string;
  startedAt: Date;
  deadline: Date;
  /** Left out for a sign-in; set when it is the agent's permission that is missing. */
  ask?: "setup" | "renew";
}

interface DeviceRow {
  id: string;
  platform: string;
  pushToken: string | null;
  voipToken: string | null;
  liveStartToken?: string | null;
  liveCardToken?: string | null;
  liveCardItemId?: string | null;
  liveQuiet?: boolean;
  apnsEnv: string;
}

const apns = () => {
  const key = process.env.APNS_KEY?.replace(/\\n/g, "\n");
  const keyId = process.env.APNS_KEY_ID;
  const teamId = process.env.APNS_TEAM_ID;
  if (!key || !keyId || !teamId) return null;
  return { key, keyId, teamId, bundleId: process.env.APNS_BUNDLE_ID || "io.assentry.app" };
};

export const pushConfigured = () => ({ ios: Boolean(apns()), android: Boolean(fcmAccount()) });

function logInstead(kind: string, devices: DeviceRow[], m: PushMessage) {
  if (process.env.NODE_ENV === "test") return;
  console.log(`[push] ${kind} to ${devices.length} phone(s): ${m.title}. ${m.body}`);
}

/**
 * A sign-in reaches an iPhone that can take it as one thing on the locked
 * screen: the card, ringing as it arrives. No notification beside it, and no
 * second card at a later step. "notify" means this phone gets the ordinary
 * notification instead: it can't take a card, or Apple wouldn't.
 */
async function sendCard(d: DeviceRow, m: PushMessage): Promise<"sent" | "already" | "notify"> {
  if (!m.card || d.platform !== "ios" || !d.pushToken || !d.liveStartToken) return "notify";
  if (m.cardShown) return "already";
  const ok = await apnsSend(d, d.liveStartToken, liveStartPayload({ ...m, card: m.card }), 60, "liveactivity");
  return ok ? "sent" : "notify";
}

/** Rings the card that is already up: its own tone, and nothing new on screen. */
export function liveRingPayload(m: PushMessage & { card: LiveCard }, now = new Date()) {
  const { aps } = liveStartPayload({ ...m, ring: true }, now);
  return {
    aps: {
      timestamp: aps.timestamp,
      event: "update",
      "content-state": aps["content-state"],
      "stale-date": aps["stale-date"],
      alert: aps.alert,
    },
  };
}

/**
 * Rings the card again, on the phones showing it. iPhone plays only a short
 * part of the tone for each push to a card, so one ring is several of them.
 */
export async function ringCardAgain(devices: DeviceRow[], m: PushMessage): Promise<void> {
  if (!m.card) return;
  for (const d of devices) {
    if (d.platform !== "ios" || !d.liveCardToken || d.liveCardItemId !== m.itemId) continue;
    await apnsSend(d, d.liveCardToken, liveRingPayload({ ...m, card: m.card }), 60, "liveactivity");
  }
}

/**
 * Drops the card down again without a sound. iPhone shows it for only a few
 * seconds per alert, so a few of these keep it in front of them longer.
 */
export async function showCardAgain(devices: DeviceRow[], m: PushMessage): Promise<void> {
  if (!m.card) return;
  for (const d of devices) {
    if (d.platform !== "ios" || !d.liveQuiet || !d.liveCardToken || d.liveCardItemId !== m.itemId) continue;
    await apnsSend(d, d.liveCardToken, liveQuietPayload({ ...m, card: m.card }), 30, "liveactivity");
  }
}

export function liveQuietPayload(m: PushMessage & { card: LiveCard }, now = new Date()) {
  const { aps } = liveRingPayload(m, now);
  return { aps: { ...aps, alert: { ...aps.alert, sound: "silence.caf" } } };
}

/** A notification. Urgent ones break through Focus (iPhone) and use the urgent channel (Android). */
export async function sendAlert(devices: DeviceRow[], m: PushMessage, urgent: boolean): Promise<boolean> {
  if (!devices.length) return false;
  let any = false;
  for (const d of devices) {
    const card = await sendCard(d, m);
    if (card !== "notify") {
      any ||= card === "sent";
      continue;
    }
    if (d.platform === "ios" && d.pushToken) {
      const ok = await apnsSend(d, d.pushToken, {
        aps: {
          alert: { title: m.title, body: m.body },
          sound: "default",
          "interruption-level": urgent ? "time-sensitive" : "active",
          "thread-id": m.kind,
        },
        assentry: { type: urgent ? "urgent" : "notify", id: m.id, kind: m.kind, itemId: m.itemId },
      });
      any ||= ok;
    } else if (d.platform === "android" && d.pushToken) {
      const ok = await fcmSend(d, {
        token: d.pushToken,
        android: { priority: "HIGH", notification: { channel_id: urgent ? "urgent" : "needs_you", tag: m.kind } },
        notification: { title: m.title, body: m.body },
        data: { type: urgent ? "urgent" : "notify", id: m.id, kind: m.kind, itemId: m.itemId },
      });
      any ||= ok;
    }
  }
  return any;
}

/**
 * Rings the phone. iPhone: a time-sensitive alert that plays the app's ringing
 * sound (ring.caf, up to 30 seconds) and opens the full-screen request when tapped.
 * Android: a data message; the app shows its own full-screen ringing request.
 */
// A ring delivered as a call means CallKit, and CallKit is the telephony
// screen: it brings the ringtone, the answer button and the call-ended chrome
// with it. A ring from an agent is not a phone call and shouldn't feel like
// one, so by default it goes out as a notification instead. That reaches a
// closed phone just as well and rings for the sound's full length.
//
// The phones stay registered for VoIP, so this one word puts the call back.
const RING_AS_CALL: boolean = false;

/** The tones the app carries. */
export const RING_TONES = ["chime", "bell", "pulse", "marimba", "alert"] as const;

// Chime keeps the file name every build of the app has, so an older one still rings.
const toneFile = (tone?: string) =>
  tone && tone !== "chime" && (RING_TONES as readonly string[]).includes(tone) ? `tone_${tone}.caf` : "ring.caf";

// ActivityKit reads a Date as seconds since 2001, Swift's own reference date.
const appleDate = (d: Date) => d.getTime() / 1000 - 978_307_200;

/** The push that creates the lock screen card, and rings as it arrives. */
export function liveStartPayload(m: PushMessage & { card: LiveCard }, now = new Date()) {
  const { startedAt, deadline, ...words } = m.card;
  return {
    aps: {
      timestamp: Math.floor(now.getTime() / 1000),
      event: "start",
      "attributes-type": "WaitingAttributes",
      attributes: {},
      "content-state": {
        ...words,
        startedAt: appleDate(startedAt),
        deadline: appleDate(deadline),
        requestId: m.itemId,
        opens: "activity",
        more: 0,
      },
      "stale-date": Math.floor(deadline.getTime() / 1000),
      alert: { title: m.title, body: m.body, sound: m.ring ? toneFile(m.tone) : "default" },
    },
  };
}

export async function sendRing(devices: DeviceRow[], m: PushMessage): Promise<boolean> {
  if (!devices.length) return false;
  let any = false;
  for (const d of devices) {
    const card = await sendCard(d, m);
    if (card === "already" && m.card && d.liveCardToken && d.liveCardItemId === m.itemId) {
      any ||= await apnsSend(d, d.liveCardToken, liveRingPayload({ ...m, card: m.card }), 60, "liveactivity");
      continue;
    }
    if (card !== "notify") {
      any ||= card === "sent";
      continue;
    }
    // Only when a ring is meant to arrive as a call: full screen, over the
    // lock screen, ringing. The app shows the request itself once the person
    // answers, so the push carries only what the call screen says.
    if (RING_AS_CALL && d.platform === "ios" && d.voipToken) {
      const ok = await apnsSend(
        d,
        d.voipToken,
        { assentry: { type: "ring", id: m.id, kind: m.kind, itemId: m.itemId, title: m.title, agentName: m.agentName } },
        60,
        "voip",
      );
      any ||= ok;
    } else if (d.platform === "ios" && d.pushToken) {
      // The ring itself: a time-sensitive notification, which reaches a closed
      // app and breaks through a Focus. It can't take over the screen, and it
      // rings for as long as the sound lasts — ring.caf runs 27.7s, just under
      // the 30s Apple allows.
      const ok = await apnsSend(
        d,
        d.pushToken,
        {
          aps: {
            alert: { title: m.title, body: m.body },
            sound: toneFile(m.tone),
            "interruption-level": "time-sensitive",
            "thread-id": m.kind,
            // Allow and Not now, on the notification itself, so a sign-in can
            // be answered from the lock screen without opening the app.
            //
            // Only a sign-in. It is the one ask with a clean yes or no that a
            // button can finish: a detail has to be typed in and a permission
            // renewed. Buttons on those would promise something they cannot
            // do. The app refuses any other kind for the same reason, so a
            // category sent by mistake still answers nothing.
            ...(m.kind === "site" ? { category: "assentry.ring" } : {}),
          },
          assentry: { type: "ring", id: m.id, kind: m.kind, itemId: m.itemId },
        },
        // A ring that can't arrive within a minute is no use.
        60,
      );
      any ||= ok;
    } else if (d.platform === "android" && d.pushToken) {
      // Data only: the app shows its full-screen call itself.
      const ok = await fcmSend(d, {
        token: d.pushToken,
        android: { priority: "HIGH", ttl: "60s" },
        data: { type: "ring", id: m.id, kind: m.kind, itemId: m.itemId, title: m.title, body: m.body, agentName: m.agentName ?? "Your agent" },
      });
      any ||= ok;
    }
  }
  return any;
}

// ---- Apple ----

let apnsJwt: { token: string; at: number } | null = null;
function apnsBearer(cfg: NonNullable<ReturnType<typeof apns>>): string {
  // Apple accepts a token for an hour and asks that it be reused, not remade per push.
  if (apnsJwt && Date.now() - apnsJwt.at < 50 * 60 * 1000) return apnsJwt.token;
  const token = jwt.sign({ iss: cfg.teamId, iat: Math.floor(Date.now() / 1000) }, cfg.key, {
    algorithm: "ES256",
    header: { alg: "ES256", kid: cfg.keyId },
  });
  apnsJwt = { token, at: Date.now() };
  return token;
}

async function apnsSend(
  device: DeviceRow,
  token: string,
  payload: object,
  expiresIn = 3600,
  // A ring goes as a VoIP push, which is what lets it take over a locked phone
  // as a call. Apple keeps that on its own topic and refuses it on any other.
  pushType: "alert" | "voip" | "liveactivity" = "alert",
): Promise<boolean> {
  const cfg = apns();
  if (!cfg) {
    if (process.env.NODE_ENV === "production") return false;
    const type = (payload as { assentry?: { type?: string } }).assentry?.type ?? "alert";
    logInstead(`${type} (iPhone)`, [device], payloadMessage(payload));
    return false;
  }
  const host = device.apnsEnv === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
  const body = JSON.stringify(payload);
  return new Promise((resolve) => {
    const client = http2.connect(host);
    client.on("error", () => resolve(false));
    const req = client.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      authorization: `bearer ${apnsBearer(cfg)}`,
      "apns-topic":
        pushType === "voip"
          ? `${cfg.bundleId}.voip`
          : pushType === "liveactivity"
            ? `${cfg.bundleId}.push-type.liveactivity`
            : cfg.bundleId,
      "apns-push-type": pushType,
      "apns-priority": "10",
      "apns-expiration": String(Math.floor(Date.now() / 1000) + expiresIn),
      "content-type": "application/json",
    });
    let status = 0;
    let text = "";
    req.on("response", (h) => (status = Number(h[":status"])));
    req.on("data", (c) => (text += c));
    req.on("end", async () => {
      client.close();
      if (status === 200) return resolve(true);
      // The phone no longer has this address: stop using it.
      if (status === 410 || /BadDeviceToken|Unregistered|DeviceTokenNotForTopic/.test(text)) {
        await prisma.device
          .update({
            where: { id: device.id },
            data:
              pushType === "voip"
                ? { voipToken: null }
                : pushType === "liveactivity"
                  ? token === device.liveCardToken
                    ? { liveCardToken: null }
                    : { liveStartToken: null }
                  : { pushToken: null },
          })
          .catch(() => {});
      } else if (process.env.NODE_ENV !== "test") {
        console.error(`[push] Apple said ${status}: ${text}`);
      }
      resolve(false);
    });
    req.setTimeout(10_000, () => {
      req.close();
      resolve(false);
    });
    req.end(body);
  });
}

function payloadMessage(payload: object): PushMessage {
  const p = payload as { aps?: { alert?: { title: string; body: string } }; assentry?: PushMessage };
  return { id: p.assentry?.id ?? "", kind: p.assentry?.kind ?? "", itemId: "", title: p.aps?.alert?.title ?? "", body: p.aps?.alert?.body ?? "", agentName: null };
}

// ---- Google ----

interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
}

let fcmCache: ServiceAccount | null | undefined;
function fcmAccount(): ServiceAccount | null {
  if (fcmCache !== undefined) return fcmCache;
  try {
    const raw = process.env.FCM_SERVICE_ACCOUNT ?? (process.env.FCM_SERVICE_ACCOUNT_FILE ? fs.readFileSync(process.env.FCM_SERVICE_ACCOUNT_FILE, "utf8") : null);
    fcmCache = raw ? (JSON.parse(raw) as ServiceAccount) : null;
  } catch {
    fcmCache = null;
  }
  return fcmCache;
}

let fcmToken: { token: string; until: number } | null = null;
async function fcmBearer(a: ServiceAccount): Promise<string | null> {
  if (fcmToken && Date.now() < fcmToken.until) return fcmToken.token;
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: a.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 },
    a.private_key,
    { algorithm: "RS256" },
  );
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  }).catch(() => null);
  if (!res?.ok) return null;
  const j = (await res.json()) as { access_token: string; expires_in: number };
  fcmToken = { token: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
  return j.access_token;
}

async function fcmSend(device: DeviceRow, message: Record<string, unknown> & { data: Record<string, string> }): Promise<boolean> {
  const a = fcmAccount();
  if (!a) {
    if (process.env.NODE_ENV === "production") return false;
    logInstead(`${message.data.type} (Android)`, [device], { ...(message.data as unknown as PushMessage) });
    return false;
  }
  const bearer = await fcmBearer(a);
  if (!bearer) return false;
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${a.project_id}/messages:send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  }).catch(() => null);
  if (res?.ok) return true;
  const text = res ? await res.text() : "";
  if (res && (res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(text))) {
    await prisma.device.update({ where: { id: device.id }, data: { pushToken: null } }).catch(() => {});
  } else if (process.env.NODE_ENV !== "test") {
    console.error(`[push] Firebase said ${res?.status}: ${text}`);
  }
  return false;
}
