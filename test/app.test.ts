import { beforeEach, describe, expect, it } from "vitest";
import { requestMissingDetails } from "../src/lib/profile";
import { runReach } from "../src/lib/reach";
import { api, connectAgent, createSite, grantAgent, prisma, resetDb, signUpDeveloper, signUpUser } from "./helpers";

beforeEach(resetDb);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const PASSWORD = "correct-horse-battery";

async function appLogin(email: string) {
  const res = await api().post("/auth/app/login").send({ email, password: PASSWORD, deviceName: "Test phone", platform: "ios" });
  expect(res.status).toBe(200);
  return res.body as { token: string; refreshToken: string; user: { id: string } };
}

describe("the app stays signed in", () => {
  it("swaps refresh tokens, forgives a retry, and ends the session when an old token comes back later", async () => {
    const person = await signUpUser();
    const first = await appLogin(person.email);
    expect((await api().get("/auth/me").set(as(first.token))).status).toBe(200);

    const second = (await api().post("/auth/app/refresh").send({ refreshToken: first.refreshToken })).body;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    // A retry of the same request moments later still works.
    const retried = await api().post("/auth/app/refresh").send({ refreshToken: first.refreshToken });
    expect(retried.status).toBe(200);

    // Long after, the old token means it was copied: the session ends for everyone holding it.
    await prisma.appSession.updateMany({ data: { rotatedAt: new Date(Date.now() - 10 * 60 * 1000) } });
    const stolen = await api().post("/auth/app/refresh").send({ refreshToken: second.refreshToken });
    expect(stolen.status).toBe(401);
    expect((await api().post("/auth/app/refresh").send({ refreshToken: retried.body.refreshToken })).status).toBe(401);
    expect((await api().get("/auth/me").set(as(retried.body.token))).status).toBe(401);
  });

  it("signing out ends that phone only; log out everywhere ends them all", async () => {
    const person = await signUpUser();
    const phoneA = await appLogin(person.email);
    const phoneB = await appLogin(person.email);
    expect((await api().post("/auth/app/logout").set(as(phoneA.token))).status).toBe(200);
    expect((await api().get("/auth/me").set(as(phoneA.token))).status).toBe(401);
    expect((await api().post("/auth/app/refresh").send({ refreshToken: phoneA.refreshToken })).status).toBe(401);
    expect((await api().get("/auth/me").set(as(phoneB.token))).status).toBe(200);

    await api().post("/auth/logout-everywhere").set(as(person.token));
    expect((await api().post("/auth/app/refresh").send({ refreshToken: phoneB.refreshToken })).status).toBe(401);
  });

  it("the website's own sign-in is unchanged", async () => {
    const person = await signUpUser();
    const res = await api().post("/auth/login").send({ email: person.email, password: PASSWORD });
    expect(res.body.token).toBeTruthy();
    expect(res.body.refreshToken).toBeUndefined();
  });
});

describe("profile photo", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

  it("uploads, shows, replaces and removes, and only images are accepted", async () => {
    const person = await signUpUser();
    const upload = async (bytes: Buffer, contentType = "image/png") => {
      const start = await api().post("/me/avatar").set(as(person.token)).send({ contentType, size: bytes.length });
      expect(start.status).toBe(201);
      const url = new URL(start.body.upload.url);
      await api().put(url.pathname).set("Content-Type", contentType).send(bytes);
      return api().post(`/me/avatar/${start.body.fileId}/complete`).set(as(person.token));
    };
    expect((await api().post("/me/avatar").set(as(person.token)).send({ contentType: "application/pdf", size: 10 })).status).toBe(400);
    expect((await upload(Buffer.from("not an image at all, honestly"))).status).toBe(422);

    const done = await upload(png);
    expect(done.status).toBe(200);
    expect((await api().get("/auth/me").set(as(person.token))).body.user.avatar).toBe(done.body.avatar);
    const shown = await api().get("/me/avatar").set(as(person.token));
    expect(shown.status).toBe(200);
    expect(shown.headers["content-type"]).toBe("image/png");

    const replaced = await upload(png);
    expect(await prisma.storedFile.findUnique({ where: { id: done.body.avatar } })).toBeNull();
    expect((await api().delete("/me/avatar").set(as(person.token))).body.avatar).toBeNull();
    expect(await prisma.storedFile.findUnique({ where: { id: replaced.body.avatar } })).toBeNull();
    expect((await api().get("/me/avatar").set(as(person.token))).status).toBe(404);
  });
});

describe("reaching the person", () => {
  async function setup(rules: Record<string, unknown> = {}) {
    const person = await signUpUser();
    const phone = await appLogin(person.email);
    await api().put("/me/device").set(as(phone.token)).send({ platform: "ios", pushToken: "alert-token-123456", voipToken: "voip-token-123456", apnsEnv: "sandbox", timeZone: "Europe/London" });
    if (Object.keys(rules).length) expect((await api().put("/me/reach").set(as(phone.token)).send(rules)).status).toBe(200);
    const agent = await connectAgent(person.id);
    const dev = await signUpDeveloper();
    const site = await createSite(dev.token);
    const wait = (minutesAgo: number) =>
      prisma.siteApproval.create({
        data: { userId: person.id, partnerId: site.id, agentId: agent.id, requestedAt: new Date(Date.now() - minutesAgo * 60_000) },
      });
    return { person, phone, agent, site, wait };
  }
  const steps = (userId: string) => prisma.nudge.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }).then((n) => n.map((x) => x.step).sort());

  it("steps up over time, never sends a step twice, and stops once the person answers", async () => {
    const { person, wait } = await setup();
    const site = await wait(0);
    const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    await runReach();
    expect(await steps(person.id)).toEqual([]); // not waited long enough

    await runReach(later(2));
    await runReach(later(3));
    expect(await steps(person.id)).toEqual(["notify"]);

    await runReach(later(30));
    // Ringing is off until the person turns it on.
    expect(await steps(person.id)).toEqual(["notify", "urgent"]);

    await prisma.siteApproval.update({ where: { id: site.id }, data: { allowedAt: new Date() } });
    const before = await prisma.nudge.count();
    await prisma.user.update({ where: { id: person.id }, data: { reachRing: true } });
    await runReach(later(40));
    expect(await prisma.nudge.count()).toBe(before);
  });

  it("rings only when the person turned it on, outside quiet hours, for agents allowed to", async () => {
    const { person, phone, agent, wait } = await setup({ ring: true });
    await wait(30);
    await runReach();
    // A late run records every sign-in ring that was due; only one goes out.
    expect(await steps(person.id)).toEqual(["notify", "ring", "ring2", "ring3", "ring4", "urgent"]);
    // Only the most insistent new step goes out.
    const rings = await api().get("/me/rings").set(as(phone.token));
    expect(rings.body.rings).toHaveLength(1);
    expect(rings.body.rings[0].kind).toBe("site");
    expect((await api().post(`/me/rings/${rings.body.rings[0].id}/answered`).set(as(phone.token))).status).toBe(200);
    expect((await api().get("/me/rings").set(as(phone.token))).body.rings).toHaveLength(0);

    // The agent may not ring: other steps still happen, the ring doesn't.
    await prisma.nudge.deleteMany({});
    await api().put("/me/reach").set(as(phone.token)).send({ agents: [{ id: agent.id, mayRing: false }] });
    await runReach();
    expect(await steps(person.id)).toEqual(["notify", "urgent"]);

    // Muted: nothing at all.
    await prisma.nudge.deleteMany({});
    await api().put("/me/reach").set(as(phone.token)).send({ agents: [{ id: agent.id, mayRing: true, muted: true }] });
    await runReach();
    expect(await steps(person.id)).toEqual([]);

    // Quiet hours all day: no urgent alert and no ring, just the plain notification.
    await api().put("/me/reach").set(as(phone.token)).send({ agents: [{ id: agent.id, muted: false }], quietStart: "00:00", quietEnd: "23:59" });
    await runReach();
    expect(await steps(person.id)).toEqual(["notify"]);
  });

  it("rings a minute in, then every 1, 2, 3 or 5 minutes until 10 minutes, while the sign-in page still waits", async () => {
    for (const [every, times] of [
      [1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]],
      [2, [1, 3, 5, 7, 9]],
      [3, [1, 4, 7, 10]],
      [5, [1, 6]],
    ] as [number, number[]][]) {
      const { person, wait } = await setup({ ring: true, ringEvery: every });
      const site = await wait(0);
      const rang: number[] = [];
      for (let min = 0; min <= 30; min++) {
        const before = await prisma.nudge.count({ where: { userId: person.id, step: { startsWith: "ring" } } });
        await runReach(new Date(site.requestedAt.getTime() + min * 60_000 + 1000));
        const after = await prisma.nudge.count({ where: { userId: person.id, step: { startsWith: "ring" } } });
        if (after > before) rang.push(min);
      }
      expect([every, rang]).toEqual([every, times]);
    }
  });

  it("detail requests and suggestions ring on the same schedule; the default is every 3 minutes", async () => {
    const { person, agent } = await setup({ ring: true });
    const v = await prisma.profileValue.create({
      data: { userId: person.id, key: "name", value: "Jo", source: "agent", status: "suggested", agentId: agent.id },
    });
    for (const min of [0, 1, 2, 4, 7, 10, 13, 40]) await runReach(new Date(v.updatedAt.getTime() + min * 60_000 + 1000));
    const steps = await prisma.nudge.findMany({ where: { userId: person.id, step: { startsWith: "ring" } }, orderBy: { createdAt: "asc" } });
    expect(steps.map((n) => n.step)).toEqual(["ring", "ring2", "ring3", "ring4"]);
  });

  it("only offers ringing every 1, 2, 3 or 5 minutes", async () => {
    const { phone } = await setup();
    expect((await api().get("/me/reach").set(as(phone.token))).body).toMatchObject({ ringEvery: 3, ringEveryChoices: [1, 2, 3, 5] });
    expect((await api().put("/me/reach").set(as(phone.token)).send({ ringEvery: 4 })).status).toBe(400);
    expect((await api().put("/me/reach").set(as(phone.token)).send({ ringEvery: 5 })).body.ringEvery).toBe(5);
  });

  it("a site's request follows the rules for the agent that signed in to it: muted stays quiet, no ring when it may not", async () => {
    const person = await signUpUser();
    const phone = await appLogin(person.email);
    await api().put("/me/device").set(as(phone.token)).send({ platform: "ios", pushToken: "alert-token-123456", voipToken: "voip-token-123456", apnsEnv: "sandbox" });
    await api().put("/me/reach").set(as(phone.token)).send({ ring: true });
    const agent = await connectAgent(person.id);
    const dev = await signUpDeveloper();
    const site = await createSite(dev.token, undefined, [{ key: "name", required: true }]);
    await grantAgent(person.token, agent.id);
    const grant = await prisma.grant.findFirstOrThrow({ where: { agentId: agent.id } });
    const partner = await prisma.partner.findUniqueOrThrow({ where: { id: site.id } });
    await requestMissingDetails(partner, grant);
    const request = await prisma.fieldRequest.findFirstOrThrow({ where: { userId: person.id } });
    expect(request.agentId).toBe(agent.id);
    await prisma.fieldRequest.update({ where: { id: request.id }, data: { requestedAt: new Date(Date.now() - 30 * 60_000) } });
    const later = new Date();

    await runReach(later);
    expect(await steps(person.id)).toEqual(["notify", "ring", "ring2", "ring3", "ring4", "urgent"]);

    await prisma.nudge.deleteMany({});
    await api().put("/me/reach").set(as(phone.token)).send({ agents: [{ id: agent.id, mayRing: false }] });
    await runReach(later);
    expect(await steps(person.id)).toEqual(["notify", "urgent"]);

    await prisma.nudge.deleteMany({});
    await api().put("/me/reach").set(as(phone.token)).send({ agents: [{ id: agent.id, muted: true }] });
    await runReach(later);
    expect(await steps(person.id)).toEqual([]);
  });

  it("keeps ringing however many times an agent has rung today, once per waiting item", async () => {
    const { person, agent, wait } = await setup({ ring: true });
    for (let i = 0; i < 10; i++) {
      await prisma.nudge.create({ data: { userId: person.id, kind: "site", ref: `earlier-${i}`, itemId: "x", step: "ring", agentId: agent.id } });
    }
    const item = await wait(30);
    await runReach();
    await runReach();
    expect(await prisma.nudge.count({ where: { userId: person.id, step: "ring", itemId: item.id } })).toBe(1);
  });

  it("a suggestion is reached about by its detail's key, which the app confirms by", async () => {
    const { person, phone } = await setup({ ring: true });
    const agent = await prisma.agent.findFirstOrThrow({ where: { userId: person.id } });
    await prisma.profileValue.create({
      data: { userId: person.id, key: "name", value: "Jo", source: "agent", status: "suggested", agentId: agent.id, updatedAt: new Date(Date.now() - 30 * 60_000) },
    });
    await runReach();
    const ring = (await api().get("/me/rings").set(as(phone.token))).body.rings.find((r: { kind: string }) => r.kind === "suggestion");
    expect(ring.itemId).toBe("name");
    expect((await api().post(`/me/profile/values/${ring.itemId}/confirm`).set(as(phone.token))).status).toBe(200);
    expect((await api().get("/me/rings").set(as(phone.token))).body.rings.some((r: { kind: string }) => r.kind === "suggestion")).toBe(false);
  });

  it("emails as the last step only when the person asked for it", async () => {
    const { person, wait } = await setup({ email: true, emailAfter: 5 });
    await wait(6);
    await runReach();
    expect(await steps(person.id)).toEqual(["email", "notify"]);
  });

  it("nothing a person or an agent sends can start a ring", async () => {
    const { phone, agent } = await setup({ ring: true });
    // There is no route that rings: the only ring-related routes list rings and mark them answered.
    for (const path of ["/me/rings", "/me/reach/test", "/me/ring", "/me/rings/new"]) {
      const res = await api().post(path).set(as(phone.token)).send({});
      expect([404, 400]).toContain(res.status);
    }
    expect(await prisma.nudge.count()).toBe(0);
    // The scheduler's door is locked to anyone without the secret, agents included.
    expect((await api().post("/internal/reach")).status).toBe(401);
    expect((await api().post("/internal/reach").set("Authorization", `Bearer ${agent.token}`)).status).toBe(401);
  });

  it("only the app can register a phone, and a phone belongs to one session", async () => {
    const person = await signUpUser();
    expect((await api().put("/me/device").set(as(person.token)).send({ platform: "ios", pushToken: "abcdefghijkl" })).status).toBe(400);
    const a = await appLogin(person.email);
    const b = await appLogin(person.email);
    await api().put("/me/device").set(as(a.token)).send({ platform: "ios", pushToken: "same-phone-token" });
    await api().put("/me/device").set(as(b.token)).send({ platform: "ios", pushToken: "same-phone-token" });
    expect(await prisma.device.count({ where: { userId: person.id } })).toBe(1);
  });
});

describe("deleting the account", () => {
  it("needs the password, then removes the person and everything in it", async () => {
    const person = await signUpUser();
    const phone = await appLogin(person.email);
    const agent = await connectAgent(person.id);
    await api().post("/grants").set(as(person.token)).send({ agentId: agent.id, consentedFields: ["name"], expiresInMinutes: 60 });
    await api().put("/me/profile/values/name").set(as(person.token)).send({ value: "Ada", approved: true });
    await api().put("/me/device").set(as(phone.token)).send({ platform: "ios", pushToken: "a".repeat(64) });

    expect((await api().delete("/me").set(as(phone.token)).send({})).status).toBe(400);
    expect((await api().delete("/me").set(as(phone.token)).send({ password: "wrong password" })).status).toBe(403);
    expect(await prisma.user.findUnique({ where: { id: person.id } })).not.toBeNull();

    expect((await api().delete("/me").set(as(phone.token)).send({ password: PASSWORD })).status).toBe(200);
    expect(await prisma.user.findUnique({ where: { id: person.id } })).toBeNull();
    for (const count of [
      prisma.agent.count({ where: { userId: person.id } }),
      prisma.grant.count({ where: { userId: person.id } }),
      prisma.profileValue.count({ where: { userId: person.id } }),
      prisma.auditLog.count({ where: { userId: person.id } }),
      prisma.device.count({ where: { userId: person.id } }),
      prisma.appSession.count({ where: { userId: person.id } }),
    ]) {
      expect(await count).toBe(0);
    }
    // Every session it had is over, on the phone and the website.
    expect((await api().get("/auth/me").set(as(person.token))).status).toBe(401);
    expect((await api().post("/auth/app/refresh").send({ refreshToken: phone.refreshToken })).status).toBe(401);
    // The email is free to sign up again.
    expect((await api().post("/auth/signup").send({ email: person.email, password: PASSWORD })).status).toBe(201);
  });
});
