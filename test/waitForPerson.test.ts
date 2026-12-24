import { beforeEach, describe, expect, it } from "vitest";
import { describeWait, waitForPerson } from "../src/lib/waitForPerson";
import {
  api,
  callTool,
  connectAgent,
  createSite,
  grantAgent,
  prisma,
  profile,
  resetDb,
  setDetail,
  signIn,
  signUpDeveloper,
  signUpUser,
} from "./helpers";

beforeEach(resetDb);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const fast = { timeoutMs: 5_000, pollMs: 50 };
const later = (ms: number, fn: () => Promise<unknown>) => new Promise((r) => setTimeout(() => r(fn()), ms));
const toolText = (res: { text: string }) => {
  const json = res.text.trim().startsWith("{") ? res.text : res.text.split("\n").find((l) => l.startsWith("data:"))!.slice(5);
  return JSON.parse(json).result.content[0].text as string;
};

async function setup() {
  const person = await signUpUser();
  const agent = await connectAgent(person.id);
  await grantAgent(person.token, agent.id, ["phone_number"]);
  const dev = await signUpDeveloper();
  const site = await createSite(dev.token, undefined, [{ key: "phone_number", required: true }]);
  return { person, agent, site };
}

describe("an agent carries on the moment the person answers", () => {
  it("end to end: the site lacks a detail, the agent waits, the person fills it in, the site gets it on its next check", async () => {
    const { person, agent, site } = await setup();
    const signedIn = await signIn(site, agent.id);
    expect((await profile(site.apiKey, signedIn.credential, ["phone_number"])).missing).toEqual(["phone_number"]);

    const started = Date.now();
    const [res] = await Promise.all([
      callTool(agent.token, "wait_for_person", {}),
      later(400, () => setDetail(person.token, "phone_number", "+447911123456")),
    ]);
    const text = toolText(res);
    expect(text).toContain("provided their phone number");
    expect(text).toContain("Carry on now");
    expect(Date.now() - started).toBeLessThan(4_000);

    const after = await profile(site.apiKey, signedIn.credential, ["phone_number"]);
    expect(after.profile.phone_number).toBe("+447911123456");
    expect(after.missing).toBeUndefined();
  });

  it("says when the person dismissed the ask", async () => {
    const { person, agent, site } = await setup();
    await signIn(site, agent.id);
    const request = await prisma.fieldRequest.findFirstOrThrow({ where: { userId: person.id } });
    const [result] = await Promise.all([
      waitForPerson(agent.id, fast),
      later(200, () => api().post(`/me/requests/${request.id}/dismiss`).set(as(person.token))),
    ]);
    expect(result).toMatchObject({ status: "answered", answers: [{ kind: "request", outcome: "dismissed" }] });
    expect(describeWait(result)).toContain("chose not to provide their phone number");
  });

  it("says when the person allowed or declined a site", async () => {
    const { person, agent, site } = await setup();
    const approval = await prisma.siteApproval.create({ data: { userId: person.id, partnerId: site.id, agentId: agent.id } });
    const [allowed] = await Promise.all([
      waitForPerson(agent.id, fast),
      later(200, () => api().post(`/me/sites/${approval.id}/allow`).set(as(person.token))),
    ]);
    expect(allowed).toMatchObject({ status: "answered", answers: [{ kind: "site", outcome: "allowed", domain: site.domain }] });

    await prisma.siteApproval.update({ where: { id: approval.id }, data: { allowedAt: null, requestedAt: new Date() } });
    const [declined] = await Promise.all([
      waitForPerson(agent.id, fast),
      later(200, () => api().post(`/me/sites/${approval.id}/decline`).set(as(person.token))),
    ]);
    expect(declined).toMatchObject({ status: "answered", answers: [{ kind: "site", outcome: "declined" }] });
  });

  it("says when the person approved or removed a suggestion", async () => {
    const { person, agent } = await setup();
    await prisma.profileValue.create({ data: { userId: person.id, key: "name", value: "Jo", source: "agent", status: "suggested", agentId: agent.id } });
    const [approved] = await Promise.all([
      waitForPerson(agent.id, fast),
      later(200, () => api().post("/me/profile/values/name/confirm").set(as(person.token))),
    ]);
    expect(approved).toMatchObject({ status: "answered", answers: [{ kind: "suggestion", outcome: "approved", detail: "Full name" }] });
  });

  it("returns at once when nothing is waiting, and says so when the person hasn't answered in time", async () => {
    const { person, agent } = await setup();
    const t0 = Date.now();
    expect(await waitForPerson(agent.id, fast)).toEqual({ status: "nothing_waiting" });
    expect(Date.now() - t0).toBeLessThan(1_000);

    await prisma.profileValue.create({ data: { userId: person.id, key: "name", value: "Jo", source: "agent", status: "suggested", agentId: agent.id } });
    const result = await waitForPerson(agent.id, { timeoutMs: 300, pollMs: 50 });
    // A suggestion waits in the app for as long as it takes, so there is no
    // countdown to give the agent.
    expect(result).toEqual({ status: "still_waiting", waiting: 1, expiresInSeconds: null });
    expect(describeWait(result)).toContain("Call wait_for_person again");
  });

  it("tells the agent to keep asking, and never that it may stop", async () => {
    const { person, agent } = await setup();
    await prisma.profileValue.create({ data: { userId: person.id, key: "name", value: "Jo", source: "agent", status: "suggested", agentId: agent.id } });
    const words = describeWait(await waitForPerson(agent.id, { timeoutMs: 100, pollMs: 50 }));
    // The old wording offered a way out ("or tell them you're waiting"), and
    // agents took it after a call or two, which is how an answer gets missed.
    expect(words).not.toMatch(/tell them you'?re waiting/i);
    expect(words).toContain("Keep calling until it says they answered");
  });

  it("counts down what a held sign-in has left, so the agent knows how long to keep asking", async () => {
    const { person, agent, site } = await setup();
    await prisma.siteApproval.create({ data: { userId: person.id, partnerId: site.id, agentId: agent.id } });
    const result = await waitForPerson(agent.id, { timeoutMs: 100, pollMs: 50 });
    expect(result.status).toBe("still_waiting");
    const left = result.status === "still_waiting" ? result.expiresInSeconds : null;
    // Ten minutes from the moment the person was asked, and not a second more.
    expect(left).toBeGreaterThan(9 * 60);
    expect(left).toBeLessThanOrEqual(10 * 60);
    expect(describeWait(result)).toContain("10 minutes they have left");
  });

  it("says it is still there while it holds, so a long wait is not taken for a stalled call", async () => {
    const { person, agent } = await setup();
    await prisma.profileValue.create({ data: { userId: person.id, key: "name", value: "Jo", source: "agent", status: "suggested", agentId: agent.id } });
    const beats: number[] = [];
    await waitForPerson(agent.id, {
      timeoutMs: 400,
      pollMs: 25,
      progressEveryMs: 100,
      onWaiting: (secondsWaited) => beats.push(secondsWaited),
    });
    expect(beats.length).toBeGreaterThanOrEqual(2);
  });

  it("only waits on what this agent is waiting for", async () => {
    const { person, agent } = await setup();
    const other = await connectAgent(person.id);
    await prisma.profileValue.create({ data: { userId: person.id, key: "name", value: "Jo", source: "agent", status: "suggested", agentId: other.id } });
    expect(await waitForPerson(agent.id, fast)).toEqual({ status: "nothing_waiting" });
  });

  it("every reply that says the person was asked points the agent to wait_for_person", async () => {
    const { agent, site } = await setup();
    const { startCode } = await import("./helpers");
    const { code } = await startCode(site.apiKey);
    const text = toolText(await callTool(agent.token, "approve_sign_in", { code, siteDomain: site.domain }));
    expect(text).toContain("wait_for_person");
  });
});
