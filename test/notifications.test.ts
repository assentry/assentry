import { beforeEach, describe, expect, it, vi } from "vitest";

// Tests have no push keys: treat every notification as delivered, so it's logged.
vi.mock("../src/lib/push", async (orig) => ({
  ...(await orig<typeof import("../src/lib/push")>()),
  sendAlert: async () => true,
  sendRing: async () => true,
}));
import { runReach } from "../src/lib/reach";
import { api, connectAgent, createSite, grantAgent, prisma, resetDb, signUpDeveloper, signUpUser } from "./helpers";

beforeEach(resetDb);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

describe("the person's notifications", () => {
  it("lists only what reached them, each saying which waiting thing it was about", async () => {
    const person = await signUpUser();
    // Reaching someone needs their phone: signed in to the app, with push turned on.
    const phone = await api()
      .post("/auth/app/login")
      .send({ email: person.email, password: "correct-horse-battery", deviceName: "Test phone", platform: "ios" });
    await api()
      .put("/me/device")
      .set(as(phone.body.token))
      .send({ platform: "ios", pushToken: "alert-token-123456", voipToken: "voip-token-123456", apnsEnv: "sandbox", timeZone: "Europe/London" });
    const agent = await connectAgent(person.id);
    await grantAgent(person.token, agent.id, [], 60);
    const site = await createSite((await signUpDeveloper()).token);
    const waiting = await prisma.siteApproval.create({
      data: { userId: person.id, partnerId: site.id, agentId: agent.id, requestedAt: new Date(Date.now() - 2 * 60_000) },
    });

    // Long enough after it started waiting for the first notification.
    await runReach(new Date(Date.now() + 5 * 60_000));
    const res = await api().get("/audit?action=reached_you").set(as(person.token));
    expect(res.status).toBe(200);
    expect(res.body.logs.length).toBeGreaterThan(0);
    for (const l of res.body.logs) {
      expect(l.action).toBe("reached_you");
      expect(l.metadata).toMatchObject({ kind: "site", itemId: waiting.id, step: expect.any(String) });
    }
    // Everything else is still in the full history, just not here.
    const all = (await api().get("/audit").set(as(person.token))).body.logs;
    expect(all.some((l: { action: string }) => l.action !== "reached_you")).toBe(true);

    // Only the person's own.
    const bob = await signUpUser();
    expect((await api().get("/audit?action=reached_you").set(as(bob.token))).body.logs).toEqual([]);
  });
});
