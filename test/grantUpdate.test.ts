import { beforeEach, describe, expect, it } from "vitest";
import { api, connectAgent, createSite, grantAgent, resetDb, signIn, signUpDeveloper, signUpUser, verify } from "./helpers";

beforeEach(resetDb);

const patch = (token: string, id: string, body: object) =>
  api().patch(`/grants/${id}`).set("Authorization", `Bearer ${token}`).send(body);
const history = async (token: string, grantId: string) =>
  (await api().get(`/audit?grantId=${grantId}`).set("Authorization", `Bearer ${token}`)).body.logs as {
    action: string;
    reason: string | null;
    grantId: string;
    metadata: Record<string, unknown>;
  }[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("updating a permission instead of granting another", () => {
  it("changes the details and the time in place, and logs what changed", async () => {
    const user = await signUpUser();
    const agent = await connectAgent(user.id);
    const grant = await grantAgent(user.token, agent.id, ["name"], 10);

    const res = await patch(user.token, grant.id, { consentedFields: ["name", "email"], expiresInMinutes: 120 });
    expect(res.status).toBe(200);
    expect(res.body.grant.id).toBe(grant.id);
    expect(res.body.grant.consentedFields).toEqual(["name", "email"]);
    expect(new Date(res.body.grant.expiresAt).getTime()).toBeGreaterThan(Date.now() + 110 * 60_000);

    // Still one permission for this agent.
    const all = (await api().get("/grants").set("Authorization", `Bearer ${user.token}`)).body.grants;
    expect(all).toHaveLength(1);

    const logs = await history(user.token, grant.id);
    expect(logs.map((l) => l.action)).toEqual(["grant_updated", "grant_created"]);
    expect(logs[0].metadata).toMatchObject({ previousFields: ["name"], consentedFields: ["name", "email"], renewed: false });
  });

  it("brings a revoked permission back fresh: old passes and sign-ins stay dead, new ones work", async () => {
    const user = await signUpUser();
    const agent = await connectAgent(user.id);
    const grant = await grantAgent(user.token, agent.id);
    const dev = await signUpDeveloper();
    const site = await createSite(dev.token);
    const before = await signIn(site, agent.id);
    expect((await verify(site.apiKey, before.credential)).valid).toBe(true);

    await api().post(`/grants/${grant.id}/revoke`).set("Authorization", `Bearer ${user.token}`);
    expect((await verify(site.apiKey, before.credential)).valid).toBe(false);

    // Passes carry whole seconds, so let a second pass before renewing.
    await sleep(1100);
    const res = await patch(user.token, grant.id, { consentedFields: [], expiresInMinutes: 60 });
    expect(res.status).toBe(200);
    expect(res.body.grant.revokedAt).toBeNull();

    // The pass from before the revoke doesn't come back to life.
    expect((await verify(site.apiKey, before.credential)).valid).toBe(false);
    // Nor does its sign-in show as active again.
    const signIns = (await api().get("/me/sign-ins").set("Authorization", `Bearer ${user.token}`)).body.signIns;
    expect(signIns.every((s: { active: boolean }) => !s.active)).toBe(true);

    // A fresh sign-in under the renewed permission works.
    await sleep(1100);
    const after = await signIn(site, agent.id);
    expect((await verify(site.apiKey, after.credential)).valid).toBe(true);

    const logs = await history(user.token, grant.id);
    const updated = logs.find((l) => l.action === "grant_updated")!;
    expect(updated.reason).toBe("renewed");
    expect(updated.metadata).toMatchObject({ renewed: true, wasRevoked: true });
    expect(logs.map((l) => l.action)).toContain("grant_revoked");
  });

  it("a permission's history holds only its own entries, and only its owner's", async () => {
    const alice = await signUpUser();
    const bob = await signUpUser();
    const agent = await connectAgent(alice.id);
    const one = await grantAgent(alice.token, agent.id);
    const other = await grantAgent(alice.token, agent.id);
    await patch(alice.token, one.id, { consentedFields: ["name"], expiresInMinutes: 30 });

    const logs = await history(alice.token, one.id);
    expect(logs.length).toBe(2);
    expect(logs.every((l) => l.grantId === one.id)).toBe(true);
    expect((await history(alice.token, other.id)).length).toBe(1);
    expect(await history(bob.token, one.id)).toEqual([]);
  });

  it("refuses someone else's permission, a revoked agent, and bad input", async () => {
    const alice = await signUpUser();
    const bob = await signUpUser();
    const agent = await connectAgent(alice.id);
    const grant = await grantAgent(alice.token, agent.id);
    const body = { consentedFields: ["name"], expiresInMinutes: 30 };

    expect((await patch(bob.token, grant.id, body)).status).toBe(404);
    expect((await patch(alice.token, grant.id, { consentedFields: ["name"], expiresInMinutes: 0 })).status).toBe(400);
    expect((await api().patch(`/grants/${grant.id}`).send(body)).status).toBe(401);

    await api().post(`/agents/${agent.id}/revoke`).set("Authorization", `Bearer ${alice.token}`);
    expect((await patch(alice.token, grant.id, body)).status).toBe(409);
  });
});
