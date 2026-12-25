import { prisma } from "./prisma";
import { sendAlert } from "./push";
import { inQuietHours } from "./reach";

// Telling the person what their agents did, as it happens.
//
// This is the other half of being told things. lib/reach.ts is for when an
// agent is waiting on an answer and will not get on without one; this is for
// everything else, which needs no answer and is only worth knowing. An agent
// signing in somewhere at three in the morning is not a question, but it is
// something its owner would want to hear about.
//
// Nothing hooks the writing of history to do this: audit rows are written from
// a dozen places and wrapping them all would be a large change for a small
// feature. Instead this reads what is new every tick, which has the better
// property anyway: several things that happened at once become one
// notification rather than a burst of them.

/// Never told about here. The reaching-you ladder already tells the person
/// about these, and one thing that happened should be one notification.
const LADDER = new Set(["reached_you", "permission_requested", "agent_attempt"]);

/// Worth waking a phone for: access gained or lost, a sign-in, a site, or the
/// account itself changing. The rest is the routine traffic of an agent doing
/// what it was already allowed to do.
const IMPORTANT = new Set([
  "agent_revoked",
  "agent_reactivated",
  "agent_replaced",
  "grant_created",
  "grant_revoked",
  "grant_updated",
  "sign_in_approved",
  "site_allowed",
  "site_declined",
  "site_removed",
  "permission_request_declined",
  "logged_out_everywhere",
  "email_verified",
]);

/// A busy agent can write history every few seconds. This is the least time
/// between two notifications about it.
const QUIET_GAP_MS = 60_000;

export interface Row {
  action: string;
  createdAt: Date;
  agent: { label: string | null } | null;
  partner: { name: string | null } | null;
}

/// Which of the things that happened are worth telling this person about.
export function worthTelling<T extends { action: string }>(rows: T[], mode: string): T[] {
  if (mode === "off") return [];
  return rows.filter((r) => !LADDER.has(r.action) && (mode === "all" || IMPORTANT.has(r.action)));
}

/// What one notification says about them. Several things that happened
/// together are one notification, not a burst: a phone that buzzes six times
/// for six lines of history teaches its owner to ignore it.
export function summarise(worth: Row[]): { title: string; body: string } {
  const first = describeActivity(worth[0]);
  const more = worth.length - 1;
  return more > 0
    ? { title: `${worth.length} things happened`, body: `${first}, and ${more} more` }
    : { title: first, body: "" };
}

/// One line about one thing that happened, in the person's own terms.
export function describeActivity(row: Row): string {
  const who = row.agent?.label ?? "An agent";
  const site = row.partner?.name;
  switch (row.action) {
    case "sign_in_approved":
      return site ? `${who} signed in to ${site}` : `${who} signed in`;
    case "site_allowed":
      return site ? `You allowed ${site}` : "You allowed a site";
    case "site_declined":
      return site ? `You declined ${site}` : "You declined a site";
    case "site_removed":
      return site ? `${site} was removed` : "A site was removed";
    case "grant_created":
      return `${who} was given permission`;
    case "grant_updated":
      return `${who}'s permission changed`;
    case "grant_revoked":
      return `${who}'s permission was taken away`;
    case "agent_revoked":
      return `${who} was revoked`;
    case "agent_reactivated":
      return `${who} was turned back on`;
    case "agent_replaced":
      return `${who} was replaced`;
    case "permission_request_declined":
      return `You declined ${who}`;
    case "logged_out_everywhere":
      return "You were signed out everywhere";
    case "email_verified":
      return "Your email was confirmed";
    case "profile_access":
      return site ? `${site} read your details` : `${who} read your details`;
    case "credential_issued":
      return site ? `${who} was let in to ${site}` : `${who} was let in`;
    case "detail_suggested":
      return `${who} suggested a detail`;
    default:
      return `${who}: ${row.action.replace(/_/g, " ")}`;
  }
}

/// Tells each person what is new since they were last told. Runs on the same
/// tick as the reaching-you job.
export async function runActivityNotices(now = new Date()): Promise<{ told: number }> {
  const people = await prisma.user.findMany({
    where: { activityNotices: { not: "off" } },
    select: {
      id: true,
      activityNotices: true,
      activityToldUpTo: true,
      activityToldAt: true,
      reachQuietStart: true,
      reachQuietEnd: true,
      timeZone: true,
    },
  });

  let told = 0;
  for (const person of people) {
    // Nothing from before the person turned this on, or from before they first
    // signed in on a phone: being told what happened last week helps nobody.
    if (!person.activityToldUpTo) {
      await prisma.user.update({ where: { id: person.id }, data: { activityToldUpTo: now } });
      continue;
    }
    // Asleep: hold it. Nothing is lost, and what piles up arrives as one
    // summary once the quiet hours are over.
    if (inQuietHours(now, person.reachQuietStart, person.reachQuietEnd, person.timeZone)) continue;
    if (person.activityToldAt && now.getTime() - person.activityToldAt.getTime() < QUIET_GAP_MS) continue;

    const rows = await prisma.auditLog.findMany({
      where: { userId: person.id, createdAt: { gt: person.activityToldUpTo, lte: now } },
      orderBy: { createdAt: "asc" },
      include: { agent: { select: { label: true } }, partner: { select: { name: true } } },
    });
    const worth = worthTelling(rows, person.activityNotices);
    if (!rows.length) continue;
    if (!worth.length) {
      // Only routine traffic: move on without saying anything.
      await prisma.user.update({ where: { id: person.id }, data: { activityToldUpTo: now } });
      continue;
    }

    const devices = await prisma.device.findMany({
      where: { userId: person.id, appSession: { revokedAt: null } },
    });
    if (devices.length) {
      const { title, body } = summarise(worth);
      const sent = await sendAlert(
        devices,
        {
          id: `activity-${worth[worth.length - 1].createdAt.getTime()}`,
          kind: "activity",
          itemId: "",
          title,
          body,
          agentName: worth[0].agent?.label ?? null,
        },
        false,
      );
      if (sent) told++;
    }
    await prisma.user.update({
      where: { id: person.id },
      data: { activityToldUpTo: now, activityToldAt: now },
    });
  }
  return { told };
}
