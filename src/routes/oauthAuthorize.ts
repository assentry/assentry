import { Router } from "express";
import { z } from "zod";
import { escapeHtml, page } from "../lib/htmlPage";
import {
  generateAuthorizationCode,
  getBrowserSessionUserId,
  OAUTH_SESSION_COOKIE,
  signOAuthSession,
} from "../lib/oauth";
import { prisma } from "../lib/prisma";
import {
  clearLoginFailures,
  clientIp,
  cookieOptions,
  csrfField,
  csrfValid,
  hashCode,
  loginAllowed,
  passwordMatches,
  recordLoginFailure,
} from "../lib/security";

export const oauthAuthorizeRouter = Router();

const PLATFORM_LABELS: Record<string, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  grok: "Grok",
  other: "Other",
};

const authorizeQuerySchema = z.object({
  response_type: z.literal("code"),
  client_id: z.string(),
  redirect_uri: z.string().url(),
  state: z.string().optional().default(""),
  code_challenge: z.string(),
  code_challenge_method: z.literal("S256"),
});

async function resolveClient(clientId: string, redirectUri: string) {
  const client = await prisma.oAuthClient.findUnique({ where: { clientId } });
  if (!client || !client.redirectUris.includes(redirectUri)) return null;
  return client;
}

function hiddenOAuthFields(params: {
  response_type: string;
  client_id: string;
  redirect_uri: string;
  state: string;
  code_challenge: string;
  code_challenge_method: string;
}): string {
  return `
    <input type="hidden" name="response_type" value="${escapeHtml(params.response_type)}">
    <input type="hidden" name="client_id" value="${escapeHtml(params.client_id)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirect_uri)}">
    <input type="hidden" name="state" value="${escapeHtml(params.state)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(params.code_challenge)}">
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.code_challenge_method)}">
  `;
}

// Entry point an MCP client sends a person's browser to. Validates the
// request, then shows a login form (no session cookie yet) or the consent
// screen (session cookie present), this *is* the "Connect" experience: no
// key ever appears on screen for the end user to copy.
oauthAuthorizeRouter.get("/authorize", async (req, res) => {
  const parsed = authorizeQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).send(page("Invalid request", "<p>This connection request is missing required parameters.</p>"));
  }
  const { response_type, client_id, redirect_uri, state, code_challenge, code_challenge_method } = parsed.data;

  const client = await resolveClient(client_id, redirect_uri);
  if (!client) {
    return res.status(400).send(page("Unknown app", "<p>This app isn't registered with Assentry, or its redirect address doesn't match.</p>"));
  }

  const hidden = hiddenOAuthFields({
    response_type,
    client_id,
    redirect_uri,
    state,
    code_challenge,
    code_challenge_method,
  });

  const sessionUserId = await getBrowserSessionUserId(req);
  if (!sessionUserId) {
    return res.send(
      page(
        "Log in to Assentry",
        `<p class="hint">${escapeHtml(client.clientName ?? "An AI assistant")} wants to connect to your Assentry account.</p>
        <form method="post" action="/oauth/login">
          ${hidden}
          ${csrfField(req, res)}
          <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
          <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
          <button class="approve" type="submit">Log in</button>
        </form>`
      )
    );
  }

  // Each AI can be connected once. One that's already connected can't be
  // picked until the person disconnects it in their dashboard.
  const sessionUser = await prisma.user.findUnique({ where: { id: sessionUserId }, select: { email: true } });
  const connected = await connectedPlatforms(sessionUserId);
  const platforms = Object.entries(PLATFORM_LABELS) as [Platform, string][];
  const firstFree = platforms.find(([value]) => !connected.has(value))?.[0];
  const connectedNote = connected.size
    ? `<p class="hint">Each AI can be connected once. Already connected: <strong>${platforms
        .filter(([value]) => connected.has(value))
        .map(([, label]) => escapeHtml(label))
        .join(", ")}</strong>. To connect one of these again, disconnect it in your Assentry dashboard first.</p>`
    : "";

  res.send(
    page(
      "Connect an agent",
      `<p><strong>${escapeHtml(client.clientName ?? "An AI assistant")}</strong> wants to connect to your Assentry account. It can't do anything until you authorise it for specific actions in your Assentry dashboard.</p>
      <div class="facts">
        <p>Signed in as <strong>${escapeHtml(sessionUser?.email ?? "")}</strong></p>
        <p>After you connect, you'll return to <strong>${escapeHtml(new URL(redirect_uri).host)}</strong>. Only continue if that's the AI app you're setting up.</p>
      </div>
      <form method="post" action="/oauth/authorize">
        ${hidden}
        ${csrfField(req, res)}
        ${connectedNote}
        <label for="platform">Which AI is this?</label>
        <select id="platform" name="platform">
          ${platforms
            .map(([value, label]) =>
              connected.has(value)
                ? `<option value="${value}" disabled>${label} (already connected)</option>`
                : `<option value="${value}"${value === firstFree ? " selected" : ""}>${label}</option>`
            )
            .join("")}
        </select>
        <label for="label">Label (optional)</label>
        <input id="label" name="label" placeholder="e.g. My personal assistant" autocomplete="off">
        <button class="approve" type="submit" name="decision" value="approve">Connect</button>
        <button class="deny" type="submit" name="decision" value="deny">Cancel</button>
      </form>
      <form method="post" action="/oauth/logout">
        ${hidden}
        ${csrfField(req, res)}
        <button class="link" type="submit">Not you? Log out</button>
      </form>`
    )
  );
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
  response_type: z.literal("code"),
  client_id: z.string(),
  redirect_uri: z.string().url(),
  state: z.string().optional().default(""),
  code_challenge: z.string(),
  code_challenge_method: z.literal("S256"),
  csrf: z.string().optional(),
});

oauthAuthorizeRouter.post("/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).send(page("Invalid request", "<p>Something was missing from that submission.</p>"));
  }
  const { email, password, csrf: _csrf, ...oauthParams } = parsed.data;
  if (!csrfValid(req)) {
    return res.status(403).send(page("Expired form", "<p>This form expired. Go back to your AI app and start connecting again.</p>"));
  }
  const ip = clientIp(req);
  const allowed = await loginAllowed(email, ip);

  const user = allowed ? await prisma.user.findUnique({ where: { email } }) : null;
  if (!(await passwordMatches(user?.passwordHash, password)) || !user) {
    if (allowed) await recordLoginFailure(email, ip);
    return res
      .status(allowed ? 401 : 429)
      .send(
        page(
          "Log in to Assentry",
          `<p class="error">${allowed ? "Incorrect email or password." : "Too many failed attempts. Wait 15 minutes and try again."}</p>
          <form method="post" action="/oauth/login">
            ${hiddenOAuthFields(oauthParams)}
            ${csrfField(req, res)}
            <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
            <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
            <button class="approve" type="submit">Log in</button>
          </form>`
        )
      );
  }

  await clearLoginFailures(email);
  res.cookie(OAUTH_SESSION_COOKIE, signOAuthSession(user.id, user.sessionVersion), cookieOptions(req, 15 * 60 * 1000));

  const qs = new URLSearchParams(oauthParams).toString();
  res.redirect(`/oauth/authorize?${qs}`);
});

const consentBodySchema = z.object({
  decision: z.enum(["approve", "deny"]),
  client_id: z.string(),
  redirect_uri: z.string().url(),
  state: z.string().optional().default(""),
  code_challenge: z.string(),
  code_challenge_method: z.literal("S256"),
  platform: z.enum(["claude", "chatgpt", "grok", "other"]).default("claude"),
  label: z.string().optional(),
});

// The actual consent decision. Re-validates client_id/redirect_uri against
// the database rather than trusting the hidden form fields alone, a
// tampered form can't redirect anywhere other than an address this specific
// client actually registered.
oauthAuthorizeRouter.post("/authorize", async (req, res) => {
  const parsed = consentBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).send(page("Invalid request", "<p>Something was missing from that submission.</p>"));
  }
  const { decision, client_id, redirect_uri, state, code_challenge, code_challenge_method, platform, label } = parsed.data;

  const client = await resolveClient(client_id, redirect_uri);
  if (!client) {
    return res.status(400).send(page("Unknown app", "<p>This app isn't registered with Assentry, or its redirect address doesn't match.</p>"));
  }

  if (!csrfValid(req)) {
    return res.status(403).send(page("Expired form", "<p>This form expired. Go back to your AI app and start connecting again.</p>"));
  }

  if (decision === "deny") {
    const qs = new URLSearchParams({ error: "access_denied", state }).toString();
    return res.redirect(`${redirect_uri}?${qs}`);
  }

  const userId = await getBrowserSessionUserId(req);
  if (!userId) {
    return res.status(401).send(page("Session expired", "<p>Your session expired. Go back and log in again.</p>"));
  }

  if ((await connectedPlatforms(userId)).has(platform)) {
    return res.status(409).send(
      page(
        "Already connected",
        `<p>${escapeHtml(PLATFORM_LABELS[platform])} is already connected to your Assentry account, and each AI can be connected once.</p>
        <p class="hint">To connect it again, disconnect it in your Assentry dashboard first, then start connecting again from your AI app.</p>`
      )
    );
  }

  const agent = await prisma.agent.create({
    data: { userId, platform, label: label || undefined },
  });

  const code = generateAuthorizationCode();
  await prisma.oAuthAuthorizationCode.create({
    data: {
      code: hashCode(code),
      clientId: client.id,
      userId,
      agentId: agent.id,
      redirectUri: redirect_uri,
      codeChallenge: code_challenge,
      codeChallengeMethod: code_challenge_method,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });

  const qs = new URLSearchParams({ code, state }).toString();
  res.redirect(`${redirect_uri}?${qs}`);
});

type Platform = keyof typeof PLATFORM_LABELS;

/**
 * The AIs this person already has connected. Each can be connected once, so
 * these can't be connected again until disconnected. "Other" covers many
 * different AIs, so it never counts as taken.
 */
export async function connectedPlatforms(userId: string): Promise<Set<string>> {
  const agents = await prisma.agent.findMany({
    where: { userId, revokedAt: null, secretHash: { not: null }, platform: { not: "other" } },
    select: { platform: true },
  });
  return new Set(agents.map((a) => a.platform));
}

// "Not you?": ends the browser session and goes back to the login form for
// the same connection request.
oauthAuthorizeRouter.post("/logout", async (req, res) => {
  const parsed = authorizeQuerySchema.safeParse(req.body);
  if (!parsed.success || !csrfValid(req)) {
    return res.status(400).send(page("Invalid request", "<p>Something was missing from that submission.</p>"));
  }
  res.clearCookie(OAUTH_SESSION_COOKIE, { path: "/" });
  res.redirect(`/oauth/authorize?${new URLSearchParams(parsed.data).toString()}`);
});
