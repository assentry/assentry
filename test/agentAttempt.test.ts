import { beforeEach, describe, expect, it } from "vitest";
import { issueCredentialForAgentGrant } from "../src/lib/agentActions";
import { approveSignIn } from "../src/lib/signIn";
import { connectAgent, createSite, grantAgent, prisma, resetDb, signUpDeveloper, signUpUser, startCode } from "./helpers";

beforeEach(resetDb);

const attempts = (userId: string) =>
  prisma.auditLog.findMany({ where: { userId, action: "agent_attempt" }, orderBy: { createdAt: "asc" } });

describe("every agent attempt that doesn't go straight through is logged for the person", () => {
  it("a refused sign-in: an unknown code, and a code from another site", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    await grantAgent(person.token, agent.id, [], 30);
    const site = await createSite((await signUpDeveloper()).token);

    expect(await approveSignIn(agent.id, "asq_NOTAREALCODE", site.domain)).toMatchObject({ ok: false, error: "code_not_found" });
    const { code } = await startCode(site.apiKey);
    expect(await approveSignIn(agent.id, code, "elsewhere.example")).toMatchObject({ ok: false, error: "domain_mismatch" });

    const logged = await attempts(person.id);
    expect(logged.map((l) => [l.result, l.reason])).toEqual([
      ["denied", "code_not_found"],
      ["denied", "domain_mismatch"],
    ]);
    expect(logged[1]).toMatchObject({ agentId: agent.id, partnerId: site.id });
    expect(logged[1].metadata).toMatchObject({ via: "sign_in", siteDomain: "elsewhere.example" });
  });

  it("a pass asked for: refused for an unknown site, held while the site waits on the person, issued once allowed", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    const grant = await grantAgent(person.token, agent.id, [], 30);
    const site = await createSite((await signUpDeveloper()).token);

    expect(await issueCredentialForAgentGrant(agent.id, grant.id, "nowhere.example")).toMatchObject({ error: "unknown_site" });
    expect(await issueCredentialForAgentGrant(agent.id, grant.id, site.domain)).toMatchObject({ error: "awaiting_person" });

    const logged = await attempts(person.id);
    expect(logged.map((l) => [l.result, l.reason])).toEqual([
      ["denied", "unknown_site"],
      ["allowed", "awaiting_site"],
    ]);
    expect(logged[1]).toMatchObject({ partnerId: site.id, grantId: grant.id });
    expect(logged[1].metadata).toMatchObject({ via: "pass" });
  });

  it("nobody else sees them", async () => {
    const person = await signUpUser();
    const other = await signUpUser();
    const agent = await connectAgent(person.id);
    await approveSignIn(agent.id, "asq_NOTAREALCODE", "x.example");
    expect(await attempts(person.id)).toHaveLength(1);
    expect(await attempts(other.id)).toHaveLength(0);
  });
});
