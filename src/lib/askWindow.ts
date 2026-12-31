// How long the person has to answer something an agent is waiting on.
//
// An agent that cannot act is holding a sign-in, and that sign-in stops working
// ten minutes after the person was asked (lib/signIn.ts). After that the ask is
// dead: answering it would not let the agent carry on, and the person would be
// approving something whose shape they can no longer see. The agent has to ask
// again, which raises a fresh ask with a fresh ten minutes, and the ring ladder
// (lib/reach.ts) is built to reach them inside it.
//
// Nothing is written when an ask runs out. Being late is a fact about the clock,
// not a state to keep in step, so every reader works it out the same way and
// there is no moment where the database says one thing and the truth another.
// The agent's attempt is already in the history; once the ask stops being
// offered, that entry reads "unanswered" by itself.

export const ASK_TTL_MS = 10 * 60 * 1000;

/** Whether an ask raised at `requestedAt` can still be answered. */
export const askExpired = (requestedAt: Date, now: Date = new Date()): boolean =>
  requestedAt.getTime() + ASK_TTL_MS < now.getTime();

/** Only asks that can still be answered. */
export const stillOpen = <T extends { requestedAt: Date }>(rows: T[], now: Date = new Date()): T[] =>
  rows.filter((r) => !askExpired(r.requestedAt, now));

/** What the person is told when they answer a moment too late. */
export const ASK_EXPIRED_ERROR = "request expired";
