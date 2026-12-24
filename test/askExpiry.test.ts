import { beforeEach, describe, expect, it } from "vitest";
import { ASK_TTL_MS } from "../src/lib/askWindow";
import { runReach } from "../src/lib/reach";
import { describeWait, waitForPerson } from "../src/lib/waitForPerson";
import { api, connectAgent, createSite, grantAgent, prisma, resetDb, signUpDeveloper, signUpUser } from "./helpers";

beforeEach(resetDb);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const longAgo = () => new Date(Date.now() - ASK_TTL_MS - 60_000);

/** A site an agent asked about, raised however long ago. */
async function askedAbout(requestedAt: Date) {
  const person = await signUpUser();
  const agent = await connectAgent(person.id);
  await grantAgent(person.token, agent.id, ["phone_number"]);
  const dev = await signUpDeveloper();
  const site = await createSite(dev.token, undefined, [{ key: "phone_number", required: true }]);
  const ask = await prisma.siteApproval.create({
    data: { userId: person.id, partnerId: site.id, agentId: agent.id, requestedAt },
  });
  return { person, agent, site, ask };
}

describe("an ask the person did not answer in time is dead", () => {
  it("is no longer offered to answer, and no longer counted", async () => {
    const { person } = await askedAbout(longAgo());
    const sites = await api().get("/me/sites").set(as(person.token));
    expect(sites.body.pending).toEqual([]);
    const notices = await api().get("/me/notices").set(as(person.token));
    expect(notices.body.sites).toBe(0);
  });

  it("is still offered while there is time left", async () => {
    const { person } = await askedAbout(new Date());
    const sites = await api().get("/me/sites").set(as(person.token));
    expect(sites.body.pending).toHaveLength(1);
    expect((await api().get("/me/notices").set(as(person.token))).body.sites).toBe(1);
  });

  it("says the request expired rather than allowing it", async () => {
    const { person, ask } = await askedAbout(longAgo());
    const res = await api().post(`/me/sites/${ask.id}/allow`).set(as(person.token));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("request expired");
    // And nothing was granted: the site is not trusted by a tap that came late.
    expect((await prisma.siteApproval.findUnique({ where: { id: ask.id } }))!.allowedAt).toBeNull();
  });

  it("says the same when the person declines it late", async () => {
    const { person, ask } = await askedAbout(longAgo());
    const res = await api().post(`/me/sites/${ask.id}/decline`).set(as(person.token));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("request expired");
  });

  it("is not escalated once it is dead, though everything due inside the window still goes", async () => {
    const { person } = await askedAbout(new Date());
    // An email an hour later, about an ask that died at ten minutes, is news the
    // person can do nothing with.
    await api().put("/me/reach").set(as(person.token)).send({ email: true, emailAfter: 60 });
    await runReach(new Date(Date.now() + 90 * 60_000));
    const steps = (await prisma.nudge.findMany({ where: { userId: person.id } })).map((n) => n.step);
    expect(steps).not.toContain("email");
    // What fell due while it was still answerable is sent even by a late run.
    expect(steps).toContain("notify");
  });

  it("tells the waiting agent its time ran out, not to keep asking", async () => {
    const { agent } = await askedAbout(longAgo());
    const result = await waitForPerson(agent.id, { timeoutMs: 100, pollMs: 50 });
    expect(result.status).toBe("still_waiting");
    const words = describeWait(result);
    expect(words).toContain("Their time to answer has run out");
    expect(words).toContain("start again");
    expect(words).not.toContain("Keep calling");
  });
});
