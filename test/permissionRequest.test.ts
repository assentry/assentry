import { beforeEach, describe, expect, it } from "vitest";
import { issueCredentialForAgentGrant } from "../src/lib/agentActions";
import { runReach, waitingItems } from "../src/lib/reach";
import { approveSignIn } from "../src/lib/signIn";
import { describeWait, waitForPerson } from "../src/lib/waitForPerson";
import {
  allowPendingSite,
  api,
  collect,
  connectAgent,
  createSite,
  grantAgent,
  prisma,
  resetDb,
  signIn,
  signUpDeveloper,
  signUpUser,
  startCode,
  verify,
} from "./helpers";

beforeEach(resetDb);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const later = (ms: number, fn: () => Promise<unknown>) => new Promise((r) => setTimeout(() => r(fn()), ms));
const fast = { timeoutMs: 3_000, pollMs: 100 };

/** A person, an agent whose permission has run out, and a site it already used. */
async function setup() {
  const person = await signUpUser();
  const agent = await connectAgent(person.id);
  const grant = await grantAgent(person.token, agent.id, ["name"], 60);
  const dev = await signUpDeveloper();
  const site = await createSite(dev.token);
  await signIn(site, agent.id); // allows the site, so only the permission is in the way
  await prisma.grant.update({ where: { id: grant.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
  return { person, agent, grant, site };
}

describe("an agent without an active permission asks the person instead of failing", () => {
  it("holds the sign-in, shows it in the app, rings, and signs in once the person renews", async () => {
    const { person, agent, grant, site } = await setup();
    await prisma.user.update({ where: { id: person.id }, data: { reachRing: true } });

    const { requestId, code } = await startCode(site.apiKey);
    const approved = await approveSignIn(agent.id, code, site.domain);
    expect(approved).toMatchObject({ ok: true, awaitingPerson: true, awaiting: "permission" });
    if (!approved.ok) throw new Error("not approved");

    // The site waits for the person rather than being refused.
    expect(await collect(site.apiKey, requestId, approved.collectSecret)).toMatchObject({ status: "pending", waitingFor: "person" });

    // It's in the app's Needs you, pointing at the permission to renew.
    const notices = (await api().get("/me/notices").set(as(person.token))).body;
    expect(notices.permissions).toHaveLength(1);
    expect(notices.permissions[0]).toMatchObject({ agent: { id: agent.id }, site: { name: expect.any(String) }, grant: { id: grant.id } });

    // And it reaches the person like anything else waiting: rings a minute in.
    const items = await waitingItems(new Date(), person.id);
    expect(items.map((i) => i.kind)).toContain("permission");
    await runReach(new Date(Date.now() + 61_000));
    const steps = (await prisma.nudge.findMany({ where: { userId: person.id, kind: "permission" } })).map((n) => n.step);
    expect(steps).toContain("ring");

    // The person renews it: the held sign-in goes through by itself.
    const renewed = await api()
      .patch(`/grants/${grant.id}`)
      .set(as(person.token))
      .send({ consentedFields: ["name"], expiresInMinutes: 30 });
    expect(renewed.status).toBe(200);
    const done = await collect(site.apiKey, requestId, approved.collectSecret);
    expect(done.status).toBe("approved");
    expect((await verify(site.apiKey, done.credential)).valid).toBe(true);

    // Nothing waits any more, and the permission's history shows the ask and the renewal.
    expect((await api().get("/me/notices").set(as(person.token))).body.permissions).toEqual([]);
    const history = (await api().get(`/audit?grantId=${grant.id}`).set(as(person.token))).body.logs.map((l: { action: string }) => l.action);
    expect(history).toEqual(expect.arrayContaining(["permission_requested", "grant_updated", "sign_in_collected"]));
  });

  it("declining refuses the held sign-in and tells the waiting agent", async () => {
    const { person, agent, site } = await setup();
    const { requestId, code } = await startCode(site.apiKey);
    const approved = await approveSignIn(agent.id, code, site.domain);
    if (!approved.ok) throw new Error("not approved");
    const id = (await prisma.permissionRequest.findUniqueOrThrow({ where: { agentId: agent.id } })).id;

    const [result] = await Promise.all([
      waitForPerson(agent.id, fast),
      later(200, () => api().post(`/me/permission-requests/${id}/decline`).set(as(person.token))),
    ]);
    expect(result).toMatchObject({ status: "answered", answers: [{ kind: "permission", outcome: "declined" }] });
    expect(describeWait(result)).toContain("declined to renew your permission");
    expect(await collect(site.apiKey, requestId, approved.collectSecret)).toMatchObject({ status: "denied", reason: "person_declined" });

    // Only once: declining again finds nothing waiting.
    expect((await api().post(`/me/permission-requests/${id}/decline`).set(as(person.token))).status).toBe(404);
  });

  it("an agent that never had a permission waits for the person to set one up", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    const dev = await signUpDeveloper();
    const site = await createSite(dev.token);
    const { requestId, code } = await startCode(site.apiKey);
    const approved = await approveSignIn(agent.id, code, site.domain);
    expect(approved).toMatchObject({ ok: true, awaiting: "permission" });
    if (!approved.ok) throw new Error("not approved");
    expect(await collect(site.apiKey, requestId, approved.collectSecret)).toMatchObject({ status: "pending", waitingFor: "person" });
    expect((await api().get("/me/notices").set(as(person.token))).body.permissions[0].grant).toBeNull();

    // Setting one up answers it; the site, never allowed before, is asked about next.
    await grantAgent(person.token, agent.id, [], 30);
    expect(await collect(site.apiKey, requestId, approved.collectSecret)).toMatchObject({ status: "pending", waitingFor: "person" });
    await allowPendingSite(site.domain);
    expect((await collect(site.apiKey, requestId, approved.collectSecret)).status).toBe("approved");
  });

  it("asking again while it's waiting starts it afresh, so each attempt is reached on its own, and a pass fetched directly asks too", async () => {
    const { agent, grant, site } = await setup();
    const first = await issueCredentialForAgentGrant(agent.id, grant.id, site.domain);
    expect(first).toMatchObject({ ok: false, error: "awaiting_permission" });
    const asked = await prisma.permissionRequest.findUniqueOrThrow({ where: { agentId: agent.id } });

    await new Promise((r) => setTimeout(r, 50));
    const { code } = await startCode(site.apiKey);
    await approveSignIn(agent.id, code, site.domain);
    const again = await prisma.permissionRequest.findUniqueOrThrow({ where: { agentId: agent.id } });
    expect(again.requestedAt.getTime()).toBeGreaterThan(asked.requestedAt.getTime());
    expect(await prisma.permissionRequest.count()).toBe(1);
  });

  it("someone else can't decline it", async () => {
    const { agent } = await setup();
    const bob = await signUpUser();
    const { site } = { site: await createSite((await signUpDeveloper()).token) };
    const { code } = await startCode(site.apiKey);
    await approveSignIn(agent.id, code, site.domain);
    const id = (await prisma.permissionRequest.findUniqueOrThrow({ where: { agentId: agent.id } })).id;
    expect((await api().post(`/me/permission-requests/${id}/decline`).set(as(bob.token))).status).toBe(404);
    expect((await prisma.permissionRequest.findUniqueOrThrow({ where: { id } })).declinedAt).toBeNull();
  });
});
