import { beforeEach, describe, expect, it } from "vitest";
import { api, connectAgent, createSite, grantAgent, prisma, resetDb, signIn, signUpDeveloper, signUpUser } from "./helpers";

beforeEach(resetDb);

describe("deleting an agent", () => {
  it("only after it's revoked, only by its owner, and its permissions and sign-ins go with it", async () => {
    const alice = await signUpUser();
    const bob = await signUpUser();
    const agent = await connectAgent(alice.id);
    await grantAgent(alice.token, agent.id, ["name"]);
    const dev = await signUpDeveloper();
    const site = await createSite(dev.token);
    await signIn(site, agent.id);
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const del = (token: string) => api().delete(`/agents/${agent.id}`).set(as(token));

    expect((await del(alice.token)).status).toBe(409); // still connected
    await api().post(`/agents/${agent.id}/revoke`).set(as(alice.token));
    expect((await del(bob.token)).status).toBe(404); // not Bob's
    const logsBefore = await prisma.auditLog.count({ where: { userId: alice.id } });

    expect((await del(alice.token)).status).toBe(200);
    expect(await prisma.agent.findUnique({ where: { id: agent.id } })).toBeNull();
    expect(await prisma.grant.count({ where: { agentId: agent.id } })).toBe(0);
    expect((await api().get("/me/sign-ins").set(as(alice.token))).body.signIns).toEqual([]);
    expect((await api().get("/agents").set(as(alice.token))).body.agents).toEqual([]);
    // Activity history stays.
    expect(await prisma.auditLog.count({ where: { userId: alice.id } })).toBe(logsBefore);
    expect((await del(alice.token)).status).toBe(404);
  });
});
