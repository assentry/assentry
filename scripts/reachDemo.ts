import crypto from "crypto";
import "dotenv/config";
import { hashPartnerKey } from "../src/lib/partnerAuth";
import { prisma } from "../src/lib/prisma";

// Local testing only. Makes one of your agents wait on you: it asks to sign
// in to a demo shop you haven't allowed yet. It rings nobody. The running
// API's reaching-you job then steps up exactly as it would for real, under
// your own rules in the app's Settings (turn on "Ring my phone" and set short
// times to see the call quickly).
//
//   npm run reach:demo -- you@example.com

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (process.env.NODE_ENV === "production" || !/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
    throw new Error("reach:demo only runs against a database on this computer.");
  }
  const email = process.argv[2];
  if (!email) throw new Error("Usage: npm run reach:demo -- you@example.com");
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) throw new Error(`No account for ${email}.`);

  const agent =
    (await prisma.agent.findFirst({ where: { userId: user.id, revokedAt: null }, orderBy: { createdAt: "asc" } })) ??
    (await prisma.agent.create({ data: { userId: user.id, platform: "other", label: "Demo agent" } }));

  const domain = "demo-shop.localhost";
  const partner =
    (await prisma.partner.findFirst({ where: { domain } })) ??
    (await prisma.partner.create({
      data: {
        name: "Demo Shop",
        domain,
        domainVerifiedAt: new Date(),
        apiKeyHash: hashPartnerKey(`assentry_${crypto.randomBytes(24).toString("hex")}`),
      },
    }));

  await prisma.siteApproval.upsert({
    where: { userId_partnerId: { userId: user.id, partnerId: partner.id } },
    create: { userId: user.id, partnerId: partner.id, agentId: agent.id },
    update: { agentId: agent.id, requestedAt: new Date(), allowedAt: null, declinedAt: null },
  });

  const name = agent.label ?? agent.platform;
  console.log(`${name} is now waiting for you to allow Demo Shop.`);
  console.log(
    `Your rules: notification after ${user.reachNotifyAfter} min, urgent after ${user.reachUrgentAfter} min, ` +
      (user.reachRing ? `ring after ${user.reachRingAfter} min.` : "ringing is off (turn it on in the app's Settings)."),
  );
  console.log("Allow or decline it in the app (or on the website) to stop it.");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
