import { beforeEach, describe, expect, it, vi } from "vitest";

const ringCardAgain = vi.fn(async (..._args: unknown[]) => {});
const showCardAgain = vi.fn(async (..._args: unknown[]) => {});
vi.mock("../src/lib/push", async (orig) => ({
  ...(await orig<typeof import("../src/lib/push")>()),
  ringCardAgain: (...args: unknown[]) => ringCardAgain(...args),
  showCardAgain: (...args: unknown[]) => showCardAgain(...args),
}));
import { liveQuietPayload, liveStartPayload } from "../src/lib/push";
import { keepCardDown, keepRinging, RING_AGAIN_TIMES, SHOW_AGAIN_TIMES, waitingItems } from "../src/lib/reach";
import { connectAgent, createSite, prisma, resetDb, signUpDeveloper, signUpUser } from "./helpers";

beforeEach(async () => {
  await resetDb();
  ringCardAgain.mockClear();
});

/** A sign-in waiting to be allowed, and the message its ring would carry. */
async function waitingSignIn() {
  const person = await signUpUser();
  const agent = await connectAgent(person.id);
  const site = await createSite((await signUpDeveloper()).token);
  const approval = await prisma.siteApproval.create({
    data: { userId: person.id, partnerId: site.id, agentId: agent.id, requestedAt: new Date() },
  });
  const [item] = await waitingItems(new Date(), person.id);
  const message = { id: "ring", kind: item.kind, itemId: item.itemId, title: item.title, body: item.body, agentName: item.agentName, card: item.card, ring: true };
  return { approval, item, message };
}

describe("a ring on the lock screen card", () => {
  it("rings again while nobody has answered", async () => {
    const { item, message } = await waitingSignIn();
    await keepRinging(item, message, async () => {});
    expect(ringCardAgain).toHaveBeenCalledTimes(RING_AGAIN_TIMES);
  });

  it("stops once they have", async () => {
    const { approval, item, message } = await waitingSignIn();
    await keepRinging(item, message, async () => {
      await prisma.siteApproval.update({ where: { id: approval.id }, data: { allowedAt: new Date() } });
    });
    expect(ringCardAgain).not.toHaveBeenCalled();
  });
});

describe("a new card", () => {
  it("is shown again without a sound while nobody has answered", async () => {
    const { item, message } = await waitingSignIn();
    await keepCardDown(item, message, async () => {});
    expect(showCardAgain).toHaveBeenCalledTimes(SHOW_AGAIN_TIMES);
    expect(liveQuietPayload({ ...message, card: message.card! }).aps.alert.sound).toBe("silence.caf");
  });

  it("rings with the tone the person chose", async () => {
    const { message } = await waitingSignIn();
    const sound = (tone?: string) => liveStartPayload({ ...message, card: message.card!, tone }).aps.alert.sound;
    expect(sound("bell")).toBe("tone_bell.caf");
    expect(sound("chime")).toBe("ring.caf");
    expect(sound(undefined)).toBe("ring.caf");
  });
});
