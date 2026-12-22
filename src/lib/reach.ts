import { sendEmail } from "./mailer";
import { prisma } from "./prisma";
import { fieldDefFor } from "./profile";
import { sendAlert, sendRing, type PushMessage } from "./push";

// Reaching the person when an agent is waiting on them.
//
// Only the system decides to reach anyone. This job looks at what is
// waiting (a site to allow, a detail a site asked for, a detail an agent
// suggested), and, following the person's own rules, steps up: a
// notification, then an urgent one, then (if they turned it on) ringing
// their phone, and (if they turned it on) an email. Nothing a person or an
// agent sends can start a ring; agents are untrusted, so they never control
// when or how often someone is reached.
//
// Each step is recorded once per waiting thing (Nudge, unique on kind, ref,
// step), so running the job twice, or on two servers at once, never sends
// anything twice. When the thing is dealt with it stops waiting, and the
// steps simply stop.

export type WaitingKind = "site" | "request" | "suggestion";
export type Step = "notify" | "urgent" | "ring" | "email";

export interface Waiting {
  kind: WaitingKind;
  itemId: string;
  /** The item plus when it began waiting: a fresh ask about the same thing starts afresh. */
  ref: string;
  userId: string;
  agentId: string | null;
  agentName: string | null;
  since: Date;
  title: string;
  body: string;
}

/** Things stop escalating a day after they started waiting. */
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** Each agent can ring a person this many times a day at most. */
export const RINGS_PER_AGENT_PER_DAY = 3;
/** A ring the person hasn't answered stops showing after this long. */
const RING_SHOWS_FOR_MS = 2 * 60 * 1000;

const PLATFORM_NAMES: Record<string, string> = { claude: "Claude", chatgpt: "ChatGPT", grok: "Grok", other: "Your agent" };
const agentName = (a: { label: string | null; platform: string } | null | undefined) =>
  a ? (a.label ?? PLATFORM_NAMES[a.platform] ?? "Your agent") : null;

/** Everything agents are waiting on, for one person or for everyone. */
export async function waitingItems(now: Date, userId?: string): Promise<Waiting[]> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const who = userId ? { userId } : {};
  const [sites, requests, suggestions] = await Promise.all([
    prisma.siteApproval.findMany({
      where: { ...who, allowedAt: null, declinedAt: null, requestedAt: { gte: since }, partner: { revokedAt: null } },
      include: { partner: { select: { name: true, domain: true } } },
    }),
    prisma.fieldRequest.findMany({
      where: { ...who, resolvedAt: null, createdAt: { gte: since }, partner: { revokedAt: null } },
      include: { partner: { select: { name: true } } },
    }),
    prisma.profileValue.findMany({ where: { ...who, status: "suggested", updatedAt: { gte: since } } }),
  ]);
  const agentIds = [...sites.map((s) => s.agentId), ...requests.map((r) => r.agentId), ...suggestions.map((s) => s.agentId)].filter((id): id is string => Boolean(id));
  const agents = new Map(
    (await prisma.agent.findMany({ where: { id: { in: agentIds } }, select: { id: true, label: true, platform: true, revokedAt: true } })).map(
      (a) => [a.id, a],
    ),
  );
  const live = (id: string | null) => (id && agents.get(id) && !agents.get(id)!.revokedAt ? agents.get(id)! : null);

  const out: Waiting[] = [];
  for (const s of sites) {
    const agent = live(s.agentId);
    const name = agentName(agent) ?? "Your agent";
    out.push({
      kind: "site",
      itemId: s.id,
      ref: `${s.id}:${s.requestedAt.getTime()}`,
      userId: s.userId,
      agentId: agent?.id ?? null,
      agentName: agentName(agent),
      since: s.requestedAt,
      title: `${name} wants to sign in to ${s.partner.name}`,
      body: `Allow ${s.partner.domain} so your agent can carry on.`,
    });
  }
  for (const r of requests) {
    const def = await fieldDefFor(r.userId, r.key);
    if (!def) continue;
    // The agent whose sign-in made the site ask: its mute and ring rules apply.
    const agent = live(r.agentId);
    out.push({
      kind: "request",
      itemId: r.id,
      ref: `${r.id}:${r.createdAt.getTime()}`,
      userId: r.userId,
      agentId: agent?.id ?? null,
      agentName: agentName(agent),
      since: r.createdAt,
      title: `${r.partner.name} asks for your ${def.label.toLowerCase()}`,
      body: r.required ? "Your agent needs it to carry on." : "Add it if you'd like to share it.",
    });
  }
  for (const v of suggestions) {
    const def = await fieldDefFor(v.userId, v.key);
    if (!def) continue;
    const agent = live(v.agentId);
    out.push({
      kind: "suggestion",
      // The detail's key: the app confirms or removes a suggestion by key.
      itemId: v.key,
      ref: `${v.id}:${v.updatedAt.getTime()}`,
      userId: v.userId,
      agentId: agent?.id ?? null,
      agentName: agentName(agent),
      since: v.updatedAt,
      title: `${agentName(agent) ?? "Your agent"} suggested your ${def.label.toLowerCase()}`,
      body: "Approve it or remove it.",
    });
  }
  return out;
}

/** "HH:MM" on the person's clock. */
function localClock(now: Date, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: timeZone ?? "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  }
}

export function inQuietHours(now: Date, start: string | null, end: string | null, timeZone: string | null): boolean {
  if (!start || !end || start === end) return false;
  const t = localClock(now, timeZone);
  // A window like 22:00 to 07:00 runs past midnight.
  return start < end ? t >= start && t < end : t >= start || t < end;
}

const ORDER: Step[] = ["notify", "urgent", "ring"];

/** One pass: sends whatever is due. Safe to run as often as you like, anywhere. */
export async function runReach(now = new Date()): Promise<{ sent: number }> {
  const items = await waitingItems(now);
  if (!items.length) return { sent: 0 };
  const users = new Map(
    (await prisma.user.findMany({ where: { id: { in: [...new Set(items.map((i) => i.userId))] } } })).map((u) => [u.id, u]),
  );
  const agentRules = new Map(
    (
      await prisma.agent.findMany({
        where: { id: { in: items.map((i) => i.agentId).filter((id): id is string => Boolean(id)) } },
        select: { id: true, mayRing: true, muted: true },
      })
    ).map((a) => [a.id, a]),
  );

  let sent = 0;
  for (const item of items) {
    const user = users.get(item.userId);
    if (!user) continue;
    const agent = item.agentId ? agentRules.get(item.agentId) : undefined;
    // A muted agent's requests stay in the app; nothing reaches the person about them.
    if (agent?.muted) continue;

    const waited = (now.getTime() - item.since.getTime()) / 60_000;
    const quiet = inQuietHours(now, user.reachQuietStart, user.reachQuietEnd, user.timeZone);
    const due = new Set<Step>();
    if (waited >= user.reachNotifyAfter) due.add("notify");
    if (waited >= user.reachUrgentAfter && !quiet) due.add("urgent");
    if (user.reachRing && (agent?.mayRing ?? true) && waited >= user.reachRingAfter && !quiet) {
      if ((await ringsToday(item, now)) < RINGS_PER_AGENT_PER_DAY) due.add("ring");
    }
    if (user.reachEmail && waited >= user.reachEmailAfter) due.add("email");
    if (!due.size) continue;

    // Record every due step; deliver only the most insistent new one, so a
    // late run never sends a notification, an urgent alert and a ring at once.
    const fresh: { step: Step; id: string }[] = [];
    for (const step of due) {
      const nudge = await prisma.nudge
        .create({ data: { userId: item.userId, kind: item.kind, ref: item.ref, itemId: item.itemId, step, agentId: item.agentId } })
        .catch((err) => {
          if ((err as { code?: string }).code === "P2002") return null; // already done
          throw err;
        });
      if (nudge) fresh.push({ step, id: nudge.id });
    }
    const top = fresh.filter((f) => f.step !== "email").sort((a, b) => ORDER.indexOf(b.step) - ORDER.indexOf(a.step))[0];
    if (top) {
      const delivered = await deliver(top.step, top.id, item);
      await record(top.id, top.step, item, delivered);
      sent++;
    }
    const email = fresh.find((f) => f.step === "email");
    if (email) {
      const delivered = await sendEmail({
        to: user.email,
        subject: item.title,
        text: `${item.title}.\n\n${item.body}\n\nOpen the Assentry app, or go to ${webBase()}/dashboard, to answer.\n\nYou get this because you asked Assentry to email you when an agent is waiting on you. You can turn it off in the app's Settings.`,
      })
        .then(() => true)
        .catch(() => false);
      await record(email.id, "email", item, delivered);
      sent++;
    }
  }
  return { sent };
}

const webBase = () => (process.env.WEB_BASE_URL || "https://assentry.io").replace(/\/+$/, "");

async function ringsToday(item: Waiting, now: Date): Promise<number> {
  return prisma.nudge.count({
    where: {
      userId: item.userId,
      step: "ring",
      agentId: item.agentId,
      createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) },
    },
  });
}

async function deliver(step: Step, nudgeId: string, item: Waiting): Promise<boolean> {
  const devices = await prisma.device.findMany({ where: { userId: item.userId, appSession: { revokedAt: null } } });
  const message: PushMessage = {
    id: nudgeId,
    kind: item.kind,
    itemId: item.itemId,
    title: item.title,
    body: item.body,
    agentName: item.agentName,
  };
  if (step === "ring") return sendRing(devices, message);
  return sendAlert(devices, message, step === "urgent");
}

async function record(nudgeId: string, step: Step, item: Waiting, delivered: boolean) {
  await prisma.nudge.update({ where: { id: nudgeId }, data: { delivered } });
  // Activity shows only what actually reached the person (people with no
  // phone signed in would otherwise see a list of steps that went nowhere).
  if (!delivered) return;
  const said = { notify: "Notified you", urgent: "Sent you an urgent alert", ring: "Rang your phone", email: "Emailed you" }[step];
  await prisma.auditLog.create({
    data: {
      userId: item.userId,
      agentId: item.agentId,
      action: "reached_you",
      result: "allowed",
      reason: step,
      metadata: { step, kind: item.kind, about: item.title, summary: `${said}: ${item.title}` },
    },
  });
}

/** Rings the system started for this person that still need an answer, newest first. */
export async function activeRings(userId: string, now = new Date()) {
  const rings = await prisma.nudge.findMany({
    where: { userId, step: "ring", answeredAt: null, createdAt: { gte: new Date(now.getTime() - RING_SHOWS_FOR_MS) } },
    orderBy: { createdAt: "desc" },
  });
  if (!rings.length) return [];
  const waiting = new Map((await waitingItems(now, userId)).map((w) => [`${w.kind}|${w.ref}`, w]));
  return rings
    .map((r) => ({ ring: r, item: waiting.get(`${r.kind}|${r.ref}`) }))
    .filter((x): x is { ring: (typeof rings)[number]; item: Waiting } => Boolean(x.item))
    .map(({ ring, item }) => ({
      id: ring.id,
      kind: item.kind,
      itemId: item.itemId,
      title: item.title,
      body: item.body,
      agentName: item.agentName,
      createdAt: ring.createdAt,
    }));
}

export async function answerRing(userId: string, nudgeId: string): Promise<boolean> {
  const r = await prisma.nudge.updateMany({ where: { id: nudgeId, userId, step: "ring" }, data: { answeredAt: new Date() } });
  return r.count > 0;
}
