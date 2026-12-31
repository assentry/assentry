import { ASK_TTL_MS } from "./askWindow";
import { sendEmail } from "./mailer";
import { prisma } from "./prisma";
import { fieldDefFor } from "./profile";
import { ringCardAgain, sendAlert, sendRing, showCardAgain, type LiveCard, type PushMessage } from "./push";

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

export type WaitingKind = "site" | "request" | "suggestion" | "permission";
/** The first ring is "ring", later ones "ring2", "ring3" and so on, each recorded once. */
export type RingStep = "ring" | `ring${number}`;
export type Step = "notify" | "urgent" | RingStep | "email";

/**
 * Ringing, for anything waiting on the person: the first ring a minute in, then
 * every 1, 2, 3 or 5 minutes (their choice, 3 unless changed) until 10 minutes,
 * which is as long as a site's sign-in page waits (lib/signIn.ts), so every ring
 * comes while answering it still lets the agent carry on.
 */
export const FIRST_RING_MIN = 1;
export const RING_UNTIL_MIN = 10;
export const RING_EVERY_CHOICES = [1, 2, 3, 5] as const;

/** The minutes, after something began waiting, at which it rings. */
export function ringTimes(every: number): number[] {
  const step = Math.max(1, every);
  const out: number[] = [];
  for (let t = FIRST_RING_MIN; t <= RING_UNTIL_MIN; t += step) out.push(t);
  return out;
}

const ringStep = (i: number): RingStep => (i === 0 ? "ring" : `ring${i + 1}`);
/** Every ring step there can be (the most rings: one a minute). */
const RING_STEPS: RingStep[] = ringTimes(1).map((_, i) => ringStep(i));
const isRing = (step: string) => step.startsWith("ring");

export interface Waiting {
  kind: WaitingKind;
  itemId: string;
  /** The item plus when it began waiting: a fresh ask about the same thing starts afresh. */
  ref: string;
  userId: string;
  agentId: string | null;
  agentName: string | null;
  since: Date;
  /** Sign-ins and missing permissions. */
  card?: LiveCard;
  title: string;
  body: string;
}

/** Things stop escalating a day after they started waiting. */
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** A ring the person hasn't answered stops showing after this long. */
const RING_SHOWS_FOR_MS = 2 * 60 * 1000;

const PLATFORM_NAMES: Record<string, string> = { claude: "Claude", chatgpt: "ChatGPT", grok: "Grok" };

/**
 * How an agent is named to the person: "your Claude agent".
 *
 * The platform, never the label. A label is free text the person or the agent
 * chose — "Personal Auth assistance" — and a notification opening with one
 * reads like a company rather than something acting on the person's behalf.
 * The word "agent" is always present, so a glance at a lock screen can never
 * mistake it for a person. The label still names the agent inside the app,
 * where there is room to show both.
 */
export function agentPhrase(a: { platform: string } | null | undefined): string {
  const name = a ? PLATFORM_NAMES[a.platform] : null;
  return name ? `your ${name} agent` : "your agent";
}

/** The same phrase, opening a sentence: "Your Claude agent". */
export function agentPhraseAtStart(a: { platform: string } | null | undefined): string {
  const s = agentPhrase(a);
  return s[0].toUpperCase() + s.slice(1);
}

/**
 * How a site is named to the person: "oppX (oppx.com)".
 *
 * Never the name alone. A display name is chosen by whoever registered the
 * site, and two sites can pick names that read alike; the domain is the part
 * that is verified, and the part the person is really deciding about. Shown a
 * name by itself, a lookalike is indistinguishable from the real thing.
 */
export function siteName(p: { name: string | null; domain: string | null } | null | undefined): string {
  if (!p) return "a site";
  const name = p.name?.trim();
  const domain = p.domain?.trim();
  if (!domain) return name || "a site";
  // No "oppx.com (oppx.com)" when the name is already the domain.
  if (!name || name.toLowerCase() === domain.toLowerCase()) return domain;
  return `${name} (${domain})`;
}

/** What the lock screen card says, worded as the app words it (lib/data/live.dart there). */
export function liveCard(
  agent: { platform: string; label: string | null } | null,
  partner: { name: string | null; domain: string | null },
  requestedAt: Date,
): LiveCard {
  const who = agentPhraseAtStart(agent);
  const label = agent?.label?.trim() ?? "";
  const domain = partner.domain?.trim() ?? "";
  return {
    agent: label && !who.toLowerCase().includes(label.toLowerCase()) ? `${who} (${label})` : who,
    agentShort: (agent && PLATFORM_NAMES[agent.platform]) || "Agent",
    site: partner.name?.trim() || domain || "a site",
    domain,
    headline: `wants to sign in to ${siteName(partner)}`,
    startedAt: requestedAt,
    deadline: new Date(requestedAt.getTime() + ASK_TTL_MS),
  };
}

/** The same card, for an agent that has no active permission. */
export function permissionCard(
  agent: { platform: string; label: string | null },
  partner: { name: string | null; domain: string | null } | null,
  requestedAt: Date,
  hadOne: boolean,
): LiveCard {
  return {
    ...liveCard(agent, partner ?? { name: null, domain: null }, requestedAt),
    // Worded short: the card has one line for this.
    headline: partner
      ? `${hadOne ? "needs renewal" : "needs permission"} for ${siteName(partner)}`
      : hadOne ? "needs its permission renewed" : "needs your permission",
    ask: hadOne ? "renew" : "setup",
  };
}

/** Everything agents are waiting on, for one person or for everyone. */
export async function waitingItems(now: Date, userId?: string): Promise<Waiting[]> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const who = userId ? { userId } : {};
  const [sites, requests, suggestions, permissions] = await Promise.all([
    prisma.siteApproval.findMany({
      where: { ...who, allowedAt: null, declinedAt: null, requestedAt: { gte: since }, partner: { revokedAt: null } },
      include: { partner: { select: { name: true, domain: true } } },
    }),
    prisma.fieldRequest.findMany({
      where: { ...who, resolvedAt: null, requestedAt: { gte: since }, partner: { revokedAt: null } },
      include: { partner: { select: { name: true, domain: true } } },
    }),
    prisma.profileValue.findMany({ where: { ...who, status: "suggested", updatedAt: { gte: since } } }),
    prisma.permissionRequest.findMany({
      where: { ...who, answeredAt: null, declinedAt: null, requestedAt: { gte: since } },
      include: { partner: { select: { name: true, domain: true } } },
    }),
  ]);
  const agentIds = [
    ...sites.map((s) => s.agentId),
    ...requests.map((r) => r.agentId),
    ...suggestions.map((s) => s.agentId),
    ...permissions.map((p) => p.agentId),
  ].filter((id): id is string => Boolean(id));
  const agents = new Map(
    (await prisma.agent.findMany({ where: { id: { in: agentIds } }, select: { id: true, label: true, platform: true, revokedAt: true } })).map(
      (a) => [a.id, a],
    ),
  );
  const live = (id: string | null) => (id && agents.get(id) && !agents.get(id)!.revokedAt ? agents.get(id)! : null);

  const out: Waiting[] = [];
  for (const s of sites) {
    const agent = live(s.agentId);
    out.push({
      kind: "site",
      itemId: s.id,
      ref: `${s.id}:${s.requestedAt.getTime()}`,
      userId: s.userId,
      agentId: agent?.id ?? null,
      agentName: agent ? agentPhraseAtStart(agent) : null,
      since: s.requestedAt,
      // The site goes in the body, not the title. A lock screen cuts a title
      // at about forty characters, and "Your Claude agent wants to sign in to
      // oppX (oppx.com)" is fifty-three, so the site - the thing actually
      // being decided about - was the part that disappeared.
      title: `${agentPhraseAtStart(agent)} wants to sign in`,
      body: `${siteName(s.partner)}. Allow it so ${agentPhrase(agent)} can carry on.`,
      card: liveCard(agent, s.partner, s.requestedAt),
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
      ref: `${r.id}:${r.requestedAt.getTime()}`,
      userId: r.userId,
      agentId: agent?.id ?? null,
      agentName: agent ? agentPhraseAtStart(agent) : null,
      since: r.requestedAt,
      // The site asks for a detail and the site is what reads it: Assentry
      // releases it to the site, never to the agent, which is told only which
      // fields are missing. So the site is the subject here, unlike every
      // other message. Naming the agent would say it receives your details,
      // which is the opposite of how this works. The agent appears in the
      // body, which is the true part it plays: it is the one held up.
      title: r.required
        ? `${siteName(r.partner)} needs your ${def.label.toLowerCase()}`
        : `${siteName(r.partner)} would like your ${def.label.toLowerCase()}`,
      body: r.required
        ? `${agentPhraseAtStart(agent)} can't carry on without it.`
        : "Add it only if you're happy to share it.",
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
      agentName: agent ? agentPhraseAtStart(agent) : null,
      since: v.updatedAt,
      title: `${agentPhraseAtStart(agent)} suggested your ${def.label.toLowerCase()}`,
      body: "Approve it, or remove it if it's wrong.",
    });
  }
  // An agent that had a permission is asked to renew it, one that never had is set up.
  const hadGrant = new Set(
    permissions.length
      ? (
          await prisma.grant.findMany({ where: { agentId: { in: permissions.map((p) => p.agentId) } }, select: { agentId: true } })
        ).map((g) => g.agentId)
      : [],
  );
  for (const p of permissions) {
    const agent = live(p.agentId);
    // A revoked agent can't be given a permission; nothing to ask.
    if (!agent) continue;
    out.push({
      kind: "permission",
      itemId: p.id,
      ref: `${p.id}:${p.requestedAt.getTime()}`,
      userId: p.userId,
      agentId: agent.id,
      agentName: agentPhraseAtStart(agent),
      since: p.requestedAt,
      // "needs its permission renewed" never said whose permission, or what
      // for. The title states the fact; the body says what to do about it.
      title: `${agentPhraseAtStart(agent)} needs permission`,
      body: p.partner
        ? `Renew it so it can sign in to ${siteName(p.partner)}.`
        : "Renew it so it can carry on.",
      card: permissionCard(agent, p.partner, p.requestedAt, hadGrant.has(p.agentId)),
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

const ORDER: Step[] = ["notify", "urgent", ...RING_STEPS];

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

  // People with a phone that can take the lock screen card.
  const withCard = new Set(
    (
      await prisma.device.findMany({
        where: { userId: { in: [...users.keys()] }, liveStartToken: { not: null }, appSession: { revokedAt: null } },
        select: { userId: true },
      })
    ).map((d) => d.userId),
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
    // An ask an agent is holding a sign-in for stops being answerable when that
    // sign-in dies, ten minutes after the person was asked (lib/askWindow.ts).
    // Nothing is sent about it after that: being reached about something you can
    // no longer do anything about is worse than not being reached at all. A
    // suggestion holds no sign-in and keeps the day it always had.
    //
    // A step is judged by the minute it fell due, not by the minute this ran, so
    // a late or catching-up run still sends what was due inside the window. The
    // last ring falls exactly on the window's edge, and that counts as inside.
    const closes = item.kind === "suggestion" ? Infinity : ASK_TTL_MS / 60_000;
    const fell = (at: number) => waited >= at && at <= closes;
    // The card goes up as soon as they're asked; the wait before a notification
    // is for phones that only have notifications.
    if (fell(item.card && withCard.has(item.userId) ? 0 : user.reachNotifyAfter)) due.add("notify");
    if (fell(user.reachUrgentAfter) && !quiet) due.add("urgent");
    // No daily cap: people use their agents for many things.
    if (user.reachRing && (agent?.mayRing ?? true) && !quiet) {
      ringTimes(user.reachRingEvery).forEach((at, i) => {
        if (fell(at)) due.add(ringStep(i));
      });
    }
    if (user.reachEmail && fell(user.reachEmailAfter)) due.add("email");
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
      const rings = user.reachRing && (agent?.mayRing ?? true) && !quiet;
      const delivered = await deliver(top.step, top.id, item, rings, user.reachRingTone);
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

async function deliver(step: Step, nudgeId: string, item: Waiting, rings: boolean, tone: string): Promise<boolean> {
  const devices = await prisma.device.findMany({ where: { userId: item.userId, appSession: { revokedAt: null } } });
  const message: PushMessage = {
    id: nudgeId,
    kind: item.kind,
    itemId: item.itemId,
    title: item.title,
    body: item.body,
    agentName: item.agentName,
    card: item.card,
    // The tone is for a ring step: a card arriving at first is quiet.
    ring: rings && isRing(step),
    tone,
    cardShown: item.card
      ? Boolean(
          await prisma.nudge.findFirst({
            where: { kind: item.kind, ref: item.ref, delivered: true, step: { not: "email" }, id: { not: nudgeId } },
            select: { id: true },
          }),
        )
      : false,
  };
  if (isRing(step)) {
    const rang = await sendRing(devices, message);
    // Not waited for: the run has other people to reach.
    if (rang && message.ring && message.card) {
      void keepRinging(item, message).catch((err) => console.error("[reach] ring again", err));
    }
    return rang;
  }
  const sent = await sendAlert(devices, message, step === "urgent");
  // The card has just arrived: keep it in front of them a little longer.
  if (sent && message.card && !message.cardShown) {
    void keepCardDown(item, message).catch((err) => console.error("[reach] show again", err));
  }
  return sent;
}

/** How many more times a card rings after the first, and how far apart. */
export const RING_AGAIN_TIMES = 9;
export const RING_AGAIN_GAP_MS = 3_000;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** How many silent alerts follow a new card, and how far apart: about 20 seconds. */
export const SHOW_AGAIN_TIMES = 5;
export const SHOW_AGAIN_GAP_MS = 4_000;

export async function keepCardDown(item: Waiting, message: PushMessage, wait = pause): Promise<void> {
  await whileWaiting(item, message, SHOW_AGAIN_TIMES, SHOW_AGAIN_GAP_MS, showCardAgain, wait);
}

/** Makes one ring long enough to notice, and stops as soon as they've answered. */
export async function keepRinging(item: Waiting, message: PushMessage, wait = pause): Promise<void> {
  await whileWaiting(item, message, RING_AGAIN_TIMES, RING_AGAIN_GAP_MS, ringCardAgain, wait);
}

/** Sends to the card again and again, until answered, expired or done. */
async function whileWaiting(
  item: Waiting,
  message: PushMessage,
  times: number,
  gap: number,
  send: typeof ringCardAgain,
  wait: typeof pause,
): Promise<void> {
  for (let i = 0; i < times; i++) {
    await wait(gap);
    if (!message.card || message.card.deadline.getTime() <= Date.now()) return;
    if (!(await waitingItems(new Date(), item.userId)).some((w) => w.ref === item.ref)) return;
    // Read afresh: the phone may have only now given the card's address.
    const devices = await prisma.device.findMany({ where: { userId: item.userId, appSession: { revokedAt: null } } });
    await send(devices, message);
  }
}

async function record(nudgeId: string, step: Step, item: Waiting, delivered: boolean) {
  await prisma.nudge.update({ where: { id: nudgeId }, data: { delivered } });
  // Activity shows only what actually reached the person (people with no
  // phone signed in would otherwise see a list of steps that went nowhere).
  if (!delivered) return;
  const said = isRing(step) ? "Rang your phone" : { notify: "Notified you", urgent: "Sent you an urgent alert", email: "Emailed you" }[step as "notify" | "urgent" | "email"];
  await prisma.auditLog.create({
    data: {
      userId: item.userId,
      agentId: item.agentId,
      action: "reached_you",
      result: "allowed",
      reason: step,
      // itemId lets the person's Notifications open the thing it was about.
      metadata: { step, kind: item.kind, itemId: item.itemId, about: item.title, summary: `${said}: ${item.title}` },
    },
  });
}

/** Rings the system started for this person that still need an answer, newest first. */
export async function activeRings(userId: string, now = new Date()) {
  const rings = await prisma.nudge.findMany({
    where: { userId, step: { in: [...RING_STEPS] }, answeredAt: null, createdAt: { gte: new Date(now.getTime() - RING_SHOWS_FOR_MS) } },
    orderBy: { createdAt: "desc" },
  });
  if (!rings.length) return [];
  const waiting = new Map((await waitingItems(now, userId)).map((w) => [`${w.kind}|${w.ref}`, w]));
  // One ring per waiting thing: a late run can record a sign-in's rings together.
  const seen = new Set<string>();
  return rings
    .filter((r) => !seen.has(`${r.kind}|${r.ref}`) && Boolean(seen.add(`${r.kind}|${r.ref}`)))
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
  const ring = await prisma.nudge.findFirst({ where: { id: nudgeId, userId, step: { in: [...RING_STEPS] } } });
  if (!ring) return false;
  // Answering a ring answers the rings already sent about the same thing.
  await prisma.nudge.updateMany({
    where: { userId, kind: ring.kind, ref: ring.ref, step: { in: [...RING_STEPS] }, answeredAt: null },
    data: { answeredAt: new Date() },
  });
  return true;
}
