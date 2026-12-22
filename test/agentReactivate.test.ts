import { beforeEach, describe, expect, it } from "vitest";
import { api, callTool, connectAgent, grantAgent, prisma, resetDb, signUpUser } from "./helpers";

beforeEach(resetDb);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

/** What the agent's own connection is allowed to do: listing its permissions works only while it's connected. */
async function connected(agentToken: string) {
  const res = await callTool(agentToken, "list_my_authorizations", {});
  return res.status === 200 && !JSON.stringify(res.body).includes("isError\":true");
}

describe("reactivating a revoked agent", () => {
  it("brings back the same connection, keeps its permission ended until renewed, and logs both steps", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    const grant = await grantAgent(person.token, agent.id, ["name"], 60);
    expect(await connected(agent.token)).toBe(true);

    expect((await api().post(`/agents/${agent.id}/revoke`).set(as(person.token))).status).toBe(200);
    expect(await connected(agent.token)).toBe(false);

    const res = await api().post(`/agents/${agent.id}/reactivate`).set(as(person.token));
    expect(res.status).toBe(200);
    expect(res.body.agent).toMatchObject({ id: agent.id, revokedAt: null });
    // Same connection: the AI carries on without connecting again.
    expect(await connected(agent.token)).toBe(true);

    // Its permission stays ended until the person renews it in place.
    const g = await prisma.grant.findUniqueOrThrow({ where: { id: grant.id } });
    expect(g.revokedAt).not.toBeNull();
    const renewed = await api()
      .patch(`/grants/${grant.id}`)
      .set(as(person.token))
      .send({ consentedFields: ["name"], expiresInMinutes: 30 });
    expect(renewed.status).toBe(200);

    // Both steps show in the permission's history.
    const history = (await api().get(`/audit?grantId=${grant.id}`).set(as(person.token))).body.logs.map(
      (l: { action: string }) => l.action,
    );
    expect(history).toEqual(expect.arrayContaining(["agent_revoked", "agent_reactivated", "grant_updated"]));
    // Revoking twice logs once.
    await api().post(`/agents/${agent.id}/revoke`).set(as(person.token));
    await api().post(`/agents/${agent.id}/revoke`).set(as(person.token));
    expect(await prisma.auditLog.count({ where: { agentId: agent.id, action: "agent_revoked" } })).toBe(2);
  });

  it("refuses an active agent, someone else's, and a connection the AI replaced", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    expect((await api().post(`/agents/${agent.id}/reactivate`).set(as(person.token))).status).toBe(409);

    await api().post(`/agents/${agent.id}/revoke`).set(as(person.token));
    const bob = await signUpUser();
    expect((await api().post(`/agents/${agent.id}/reactivate`).set(as(bob.token))).status).toBe(404);

    // The AI connected again, replacing this connection: the old one stays off.
    const newer = await connectAgent(person.id);
    await prisma.auditLog.create({
      data: {
        userId: person.id,
        agentId: newer.id,
        action: "agent_replaced",
        result: "allowed",
        reason: "user_requested",
        metadata: { replacedAgentId: agent.id, movedGrants: 0 },
      },
    });
    const res = await api().post(`/agents/${agent.id}/reactivate`).set(as(person.token));
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("replaced");
    expect(await connected(agent.token)).toBe(false);
  });

  it("says when the AI has to connect again because its renewal key ran out", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    await api().post(`/agents/${agent.id}/revoke`).set(as(person.token));
    const res = await api().post(`/agents/${agent.id}/reactivate`).set(as(person.token));
    // The test agent never had a renewal key.
    expect(res.body.reconnect).toBe(true);
  });
});
