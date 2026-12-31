import { fieldDefFor } from "./profile";
import { prisma } from "./prisma";
import { ASK_TTL_MS } from "./askWindow";

// How an agent learns, the moment it happens, that the person answered.
//
// Agents only hear from Assentry when they call a tool, so an agent that has
// been told "the person has been asked" calls wait_for_person. The call stays
// open and returns as soon as anything this agent is waiting on gets an
// answer: a site allowed or declined, a detail a site asked for provided or
// dismissed, a suggestion approved or removed. The agent then carries on, and
// the site reads the person's details again on the agent's next request.
//
// It checks the database rather than listening in memory, so it works however
// many servers are running.

export type Answer =
  | { kind: "site"; site: string; domain: string; outcome: "allowed" | "declined" }
  | { kind: "request"; site: string; domain: string; detail: string; outcome: "provided" | "dismissed" }
  | { kind: "suggestion"; detail: string; outcome: "approved" | "removed" | "kept_private" }
  | { kind: "permission"; site: string | null; outcome: "renewed" | "declined" };

export type WaitResult =
  | { status: "answered"; answers: Answer[]; stillWaiting: number }
  | { status: "still_waiting"; waiting: number; expiresInSeconds: number | null }
  | { status: "nothing_waiting" };

/**
 * How long one call holds the line open, waiting for the person.
 *
 * Every return without an answer hands the agent another chance to give up, and
 * an agent that gives up never learns the answer. Fewer returns is therefore
 * better, whatever made the agent. The ceiling is the request limit of whatever
 * runs this API (on Vercel, maxDuration in vercel.json): hold for longer than
 * that and the call is killed, so the agent sees an error rather than a plain
 * "still waiting". The default is under every platform's limit; raise this and
 * that limit together.
 */
export const WAIT_HOLD_MS = Number(process.env.WAIT_HOLD_MS) || 25_000;

/** How often a held call says it is still there. See [waitForPerson]. */
const PROGRESS_EVERY_MS = 10_000;

const DAY_MS = 24 * 60 * 60 * 1000;

interface Snapshot {
  sites: Map<string, { site: string; domain: string }>;
  requests: Map<string, { site: string; domain: string; key: string; userId: string }>;
  suggestions: Map<string, { key: string; updatedAt: number }>;
  permissions: Map<string, { site: string | null }>;
}

async function snapshot(agentId: string, userId: string, now: Date): Promise<Snapshot> {
  const since = new Date(now.getTime() - DAY_MS);
  const [sites, requests, suggestions, permissions] = await Promise.all([
    prisma.siteApproval.findMany({
      where: { userId, agentId, allowedAt: null, declinedAt: null, requestedAt: { gte: since } },
      include: { partner: { select: { name: true, domain: true } } },
    }),
    // Requests this agent's sign-ins caused, and older ones that don't say which agent.
    prisma.fieldRequest.findMany({
      where: { userId, resolvedAt: null, OR: [{ agentId }, { agentId: null }] },
      include: { partner: { select: { name: true, domain: true } } },
    }),
    prisma.profileValue.findMany({ where: { userId, agentId, status: "suggested" } }),
    prisma.permissionRequest.findMany({
      where: { userId, agentId, answeredAt: null, declinedAt: null, requestedAt: { gte: since } },
      include: { partner: { select: { name: true } } },
    }),
  ]);
  return {
    sites: new Map(sites.map((s) => [s.id, { site: s.partner.name, domain: s.partner.domain ?? "" }])),
    requests: new Map(
      requests.map((r) => [r.id, { site: r.partner.name, domain: r.partner.domain ?? "", key: r.key, userId }]),
    ),
    suggestions: new Map(suggestions.map((v) => [v.id, { key: v.key, updatedAt: v.updatedAt.getTime() }])),
    permissions: new Map(permissions.map((p) => [p.id, { site: p.partner?.name ?? null }])),
  };
}

const size = (s: Snapshot) => s.sites.size + s.requests.size + s.suggestions.size + s.permissions.size;

async function label(userId: string, key: string): Promise<string> {
  return (await fieldDefFor(userId, key))?.label ?? key;
}

/** What became of everything in `before` that is no longer waiting. */
async function answersSince(before: Snapshot, now: Snapshot, userId: string): Promise<Answer[]> {
  const out: Answer[] = [];
  for (const [id, s] of before.sites) {
    if (now.sites.has(id)) continue;
    const row = await prisma.siteApproval.findUnique({ where: { id } });
    // Removed or asked about again by another agent: only a decision counts.
    if (row?.allowedAt) out.push({ kind: "site", site: s.site, domain: s.domain, outcome: "allowed" });
    else if (row?.declinedAt) out.push({ kind: "site", site: s.site, domain: s.domain, outcome: "declined" });
  }
  for (const [id, r] of before.requests) {
    if (now.requests.has(id)) continue;
    const row = await prisma.fieldRequest.findUnique({ where: { id } });
    out.push({
      kind: "request",
      site: r.site,
      domain: r.domain,
      detail: await label(userId, r.key),
      // Dismissing deletes the request; providing the detail marks it resolved.
      outcome: row?.resolvedAt ? "provided" : "dismissed",
    });
  }
  for (const [id, v] of before.suggestions) {
    if (now.suggestions.has(id)) continue;
    const row = await prisma.profileValue.findUnique({ where: { id } });
    out.push({
      kind: "suggestion",
      detail: await label(userId, v.key),
      outcome: !row ? "removed" : row.status === "confirmed" ? "approved" : "kept_private",
    });
  }
  for (const [id, p] of before.permissions) {
    if (now.permissions.has(id)) continue;
    const row = await prisma.permissionRequest.findUnique({ where: { id } });
    if (row?.answeredAt) out.push({ kind: "permission", site: p.site, outcome: "renewed" });
    else if (row?.declinedAt) out.push({ kind: "permission", site: p.site, outcome: "declined" });
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until the person answers anything this agent is waiting on, or until
 * `timeoutMs` passes (see [WAIT_HOLD_MS]; the agent calls again to keep
 * waiting). Returns at once when nothing is waiting.
 *
 * `onWaiting` is called every so often while it holds, with the seconds waited
 * so far, so the caller can tell its client the call is alive. A client that
 * hears nothing for minutes may drop the call as stalled, which is the one
 * thing that makes a long hold worse than a short one.
 */
export async function waitForPerson(
  agentId: string,
  {
    timeoutMs = WAIT_HOLD_MS,
    pollMs = 1_000,
    onWaiting,
    progressEveryMs = PROGRESS_EVERY_MS,
  }: {
    timeoutMs?: number;
    pollMs?: number;
    onWaiting?: (secondsWaited: number) => void;
    progressEveryMs?: number;
  } = {},
): Promise<WaitResult> {
  const agent = await prisma.agent.findUnique({ where: { id: agentId } });
  if (!agent || agent.revokedAt) return { status: "nothing_waiting" };
  const userId = agent.userId;
  const start = Date.now();
  const before = await snapshot(agentId, userId, new Date());
  if (!size(before)) return { status: "nothing_waiting" };
  let told = 0;
  for (;;) {
    await sleep(pollMs);
    const now = await snapshot(agentId, userId, new Date());
    const answers = await answersSince(before, now, userId);
    if (answers.length) return { status: "answered", answers, stillWaiting: size(now) };
    const waited = Date.now() - start;
    if (waited >= timeoutMs) {
      return {
        status: "still_waiting",
        waiting: size(now),
        expiresInSeconds: await secondsLeft(agentId, userId, new Date()),
      };
    }
    if (onWaiting && waited - told >= progressEveryMs) {
      told = waited;
      onWaiting(Math.round(waited / 1000));
    }
  }
}

/**
 * How long the person has left to answer, in seconds, or null when nothing
 * waiting has a deadline at all.
 *
 * A held sign-in is the thing that runs out: the code the agent is holding
 * stops working, and after that answering no longer helps it. A detail a site
 * asked for, or a suggestion, waits in the app until it is dealt with, so there
 * is nothing to count down.
 */
async function secondsLeft(agentId: string, userId: string, now: Date): Promise<number | null> {
  const [permissions, sites] = await Promise.all([
    prisma.permissionRequest.findMany({
      where: { userId, agentId, answeredAt: null, declinedAt: null, signInRequestId: { not: null } },
      select: { signInRequestId: true },
    }),
    prisma.siteApproval.findMany({
      where: { userId, agentId, allowedAt: null, declinedAt: null },
      select: { requestedAt: true },
    }),
  ]);
  const deadlines: number[] = [];
  if (permissions.length) {
    const held = await prisma.signInRequest.findMany({
      where: {
        id: { in: permissions.map((p) => p.signInRequestId!) },
        collectedAt: null,
        endedAt: null,
      },
      select: { expiresAt: true },
    });
    for (const h of held) deadlines.push(h.expiresAt.getTime());
  }
  // A site the person has to allow holds its code for the same window, counted
  // from when they were asked (lib/signIn.ts extends the code at that moment).
  for (const s of sites) deadlines.push(s.requestedAt.getTime() + ASK_TTL_MS);
  // A deadline already passed is reported as gone (zero or less), not hidden:
  // an agent that has run out of time needs to hear so, not keep asking.
  const soonest = deadlines.sort((a, b) => a - b)[0];
  return soonest === undefined ? null : Math.round((soonest - now.getTime()) / 1000);
}

/** "9 minutes", "1 minute", "40 seconds": the time left, in words an agent reads. */
function leftInWords(seconds: number): string {
  if (seconds < 90) return `${seconds} seconds`;
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** The answer in words, telling the agent what to do next. */
export function describeWait(result: WaitResult): string {
  if (result.status === "nothing_waiting") {
    return "Nothing you asked for is waiting on the person. Carry on with what you were doing.";
  }
  if (result.status === "still_waiting") {
    const left = result.expiresInSeconds;
    return (
      `The person hasn't answered yet (${result.waiting} waiting). They have been notified, and their phone rings. ` +
      "Call wait_for_person again now. It returns the moment they answer, so calling again costs you nothing, " +
      "and stopping is the only way the answer gets missed: nothing will reach you once you stop asking. " +
      (left === null
        ? "Keep calling until it says they answered."
        : left <= 0
          ? "Their time to answer has run out, so this ask is dead and answering it now would do nothing. " +
            "Stop waiting and start again: sign in afresh, which asks them again."
          : `Keep calling until it says they answered, or until the ${leftInWords(left)} they have left runs out.`)
    );
  }
  const lines = result.answers.map((a) => {
    if (a.kind === "site") {
      return a.outcome === "allowed"
        ? `The person allowed ${a.site} (${a.domain}). If its sign-in page is still open, it signs you in by itself; otherwise sign in again.`
        : `The person declined ${a.site} (${a.domain}). Don't sign in to it; tell them.`;
    }
    if (a.kind === "request") {
      return a.outcome === "provided"
        ? `The person provided their ${a.detail.toLowerCase()} for ${a.site} (${a.domain}). Carry on now: retry the step on that site, and it fetches the detail itself.`
        : `The person chose not to provide their ${a.detail.toLowerCase()} to ${a.site} (${a.domain}). Carry on without it if the site allows, or tell them.`;
    }
    if (a.kind === "permission") {
      const where = a.site ? ` to ${a.site}` : "";
      return a.outcome === "renewed"
        ? `The person renewed your permission. If the sign-in page${where} is still open, it signs you in by itself; otherwise sign in again.`
        : `The person declined to renew your permission. Don't sign in${where}; tell them.`;
    }
    return a.outcome === "approved"
      ? `The person approved your suggested ${a.detail.toLowerCase()}. Sites that asked for it can now get it: retry the step on the site.`
      : a.outcome === "removed"
        ? `The person removed your suggested ${a.detail.toLowerCase()}.`
        : `The person kept your suggested ${a.detail.toLowerCase()} but hasn't allowed sharing it.`;
  });
  if (result.stillWaiting) lines.push(`${result.stillWaiting} more still waiting on the person; call wait_for_person again after this.`);
  return lines.join("\n");
}
