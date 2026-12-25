import { beforeEach, describe, expect, it } from "vitest";
import { describeActivity, runActivityNotices, summarise, worthTelling } from "../src/lib/activityNotices";
import { api, connectAgent, prisma, resetDb, signUpUser } from "./helpers";

beforeEach(resetDb);

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const row = (action: string) => ({ action, createdAt: new Date(), agent: null, partner: null });

describe("telling the person what their agents did", () => {
  it("leaves out what the reaching-you ladder already tells them, whatever the setting", () => {
    // One thing that happened is one notification: an ask the person is being
    // rung about must not also arrive as news.
    for (const mode of ["important", "all"]) {
      const kept = worthTelling([row("reached_you"), row("permission_requested"), row("agent_attempt")], mode);
      expect(kept).toEqual([]);
    }
  });

  it("tells about access gained or lost, and holds back the routine traffic", () => {
    const rows = [row("grant_revoked"), row("profile_access"), row("sign_in_approved"), row("credential_issued")];
    expect(worthTelling(rows, "important").map((r) => r.action)).toEqual(["grant_revoked", "sign_in_approved"]);
    // "all" is the person asking for the routine traffic too.
    expect(worthTelling(rows, "all")).toHaveLength(4);
    expect(worthTelling(rows, "off")).toEqual([]);
  });

  it("says what happened when it is one thing, and counts them when it is several", () => {
    const one = summarise([{ ...row("agent_revoked"), agent: { label: "Claude" }, partner: null }]);
    expect(one).toEqual({ title: "Claude was revoked", body: "" });

    const many = summarise([
      { ...row("sign_in_approved"), agent: { label: "Claude" }, partner: { name: "oppX" } },
      row("grant_created"),
      row("site_allowed"),
    ]);
    expect(many.title).toBe("3 things happened");
    expect(many.body).toBe("Claude signed in to oppX, and 2 more");
  });

  it("names the agent and the site it was doing something with", () => {
    const r = { ...row("sign_in_approved"), agent: { label: "Claude" }, partner: { name: "oppX" } };
    expect(describeActivity(r)).toBe("Claude signed in to oppX");
    expect(describeActivity({ ...r, action: "grant_revoked" })).toBe("Claude's permission was taken away");
    // Nothing known about who: still a sentence, never a blank or a code.
    expect(describeActivity(row("agent_revoked"))).toBe("An agent was revoked");
  });

  it("starts from the moment it is turned on, not from the history", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    await prisma.auditLog.create({
      data: { userId: person.id, agentId: agent.id, action: "grant_revoked", result: "allowed" },
    });
    // The first run only marks where the person has got to.
    await runActivityNotices();
    const after = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect(after.activityToldUpTo).not.toBeNull();
    expect(after.activityToldAt).toBeNull();
  });

  it("moves past routine traffic without saying anything about it", async () => {
    const person = await signUpUser();
    const agent = await connectAgent(person.id);
    await runActivityNotices();
    const start = (await prisma.user.findUniqueOrThrow({ where: { id: person.id } })).activityToldUpTo!;
    await prisma.auditLog.create({
      data: { userId: person.id, agentId: agent.id, action: "profile_access", result: "allowed" },
    });
    await runActivityNotices();
    const after = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    // Read past, so it is never looked at again, but nobody was told.
    expect(after.activityToldUpTo!.getTime()).toBeGreaterThan(start.getTime());
    expect(after.activityToldAt).toBeNull();
  });

  it("is a setting the app can read and change, and changing it starts afresh", async () => {
    const person = await signUpUser();
    const phone = await api()
      .post("/auth/app/login")
      .send({ email: person.email, password: "correct-horse-battery", deviceName: "Test phone", platform: "ios" });
    const token = phone.body.token;
    expect((await api().get("/me/reach").set(as(token))).body.activity).toBe("important");

    const res = await api().put("/me/reach").set(as(token)).send({ activity: "all" });
    expect(res.status).toBe(200);
    expect(res.body.activity).toBe("all");
    const u = await prisma.user.findUniqueOrThrow({ where: { id: person.id } });
    expect(u.activityToldUpTo).not.toBeNull();

    expect((await api().put("/me/reach").set(as(token)).send({ activity: "sometimes" })).status).toBe(400);
  });
});
