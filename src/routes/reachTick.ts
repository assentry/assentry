import crypto from "crypto";
import { Router } from "express";
import { runActivityNotices } from "../lib/activityNotices";
import { runReach } from "../lib/reach";

// The scheduler calls this every minute to run the reaching-you job. It only
// sends what the person's rules say is due; calling it more often changes
// nothing. Guarded by CRON_SECRET so nobody else can make it run.
export const reachTickRouter = Router();

reachTickRouter.all("/reach", async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const given = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  const ok =
    Boolean(secret) && given.length === secret!.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret!));
  if (!ok) return res.status(401).json({ error: "not allowed" });
  const [reached, activity] = await Promise.all([runReach(), runActivityNotices()]);
  res.json({ ...reached, ...activity });
});
