<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.png">
    <img alt="Assentry" src=".github/assets/logo-light.png" width="320">
  </picture>
</p>

# Assentry core

Identity, grant, verification, audit, partner SDK and OAuth-connected agent access for Assentry: the first build slice per `STRATEGY.md` §9 and the locked agent-integration model.

## Architecture

- **Identity**: `User` signup/login (`/auth`).
- **Agent**: a connected AI orchestrator instance the user owns (`/agents`, list/revoke only). Agents are created exclusively through the OAuth consent flow below. There's no manual "create an agent" path, so no secret is ever generated for a human to copy.
- **Grant**: the consent act: a user authorises a specific agent to act on their behalf, with only the data fields they choose, until a specific time (`/grants`). Issuing a grant returns a signed **credential**: what an agent carries and presents.
- **Developer console** (`/developer/*`), separate `Developer` accounts (their session tokens are rejected on end-user routes and vice versa) that own partner apps: create an app, see a key preview, rotate or revoke the key, register account-linking redirect URIs. The full key is shown once and only its hash is stored. UI and full developer docs live at `/developers` on the frontend.
- **Verify**: the partner-facing handshake (`/verify`, API-key authenticated). Always re-checks the database (revocation, expiry, agent status), never trusts the signed token alone.
- **Profile**: scoped data disclosure (`/profile`), separate from authorisation. Returns only the intersection of what's requested and what the grant's `consentedFields` actually cover. Pull, not push: nothing is embedded in the credential itself.
- **Audit**: every verify/profile/grant/credential event is logged and viewable by the user (`/audit`).
- **OAuth** (`/oauth/*`, `/.well-known/*`), lets an AI client connect itself the way a non-technical person would expect: no key ever shown on screen. Authorization Code + PKCE with Dynamic Client Registration; the consent screen is where an `Agent` actually gets created.
- **Remote MCP server** (`/mcp`, bearer-token authenticated), what the AI talks to after connecting: `list_my_authorizations` and `get_credential`. Deliberately read-only: an agent can only *use* permissions the person already granted through the personal app, never request new ones (Option A from the design discussion).
- **Account linking** (`/link/*`), the explicit, stronger-assurance way to handle a partner's *existing* accounts (created before Assentry existed): a one-time, human-driven confirmation that the partner stores as a mapping, no password needed from then on. This is an alternative, not the primary path. See below.
- **Implicit matching, no new Assentry infrastructure**: the primary intended way to handle existing accounts: a partner's own backend decides, using only what `/verify` + `/profile` already disclose, whether to match an existing account or create one. Assentry's job stops at proving who the agent represents; what a site does with that proof is the site's business. See "What 'the agent logs in' actually means" in `STRATEGY.md` §9 for the full model.

The marketing site and personal app (consent UI) live in `frontend/` and talk to this API over HTTP via `NEXT_PUBLIC_API_BASE_URL`. Its Agents tab shows the `/mcp` address to paste into an AI's own connector settings. That's the only "setup" a person ever does; everything else happens via the OAuth login/consent redirect.

Partner sites integrate via `@assentry/sdk` ([separate public repo](https://github.com/assentry/assentry-sdk), MIT licensed) rather than calling `/verify` and `/profile` directly: a thin client plus an Express `requireGrant` middleware.

See `scripts/test-oauth-flow.mjs` for a script that plays the real MCP client role end-to-end with no shortcuts (dynamic registration, login, consent, PKCE'd token exchange, and real MCP tool calls over the remote transport), useful for verifying the backend without a real AI client. `scripts/test-account-link.mjs` does the same for the account-linking flow.

## Quickstart

With Docker running, one command starts the database, the API and the website on your computer:

```bash
npm run local   # website http://localhost:3000, API http://localhost:4000; Ctrl+C stops it
```

Verification codes are printed in that terminal instead of being emailed. Or step by step:

```bash
npm install
docker compose up -d postgres   # Postgres on localhost:55432 (5432 was already taken locally)
npx prisma migrate dev --name init
npm run seed:partner             # prints a demo partner API key; save it, it is shown once
npm run dev                      # backend on http://localhost:4000

cd frontend && npm install && npm run dev   # marketing site + personal app on http://localhost:3000
```

Open `http://localhost:3000` for the marketing site and consent UI in dev (hot reload). It defaults to calling the backend at `http://localhost:4000`; override with `NEXT_PUBLIC_API_BASE_URL` if needed. Drive the partner-facing API directly; see the handshake example below.

## Partner handshake example

Via the SDK (recommended; see [assentry-sdk's README](https://github.com/assentry/assentry-sdk)):

```ts
const assentry = new Assentry({ apiKey: process.env.ASSENTRY_API_KEY!, baseUrl: process.env.ASSENTRY_BASE_URL! });
app.get("/account", requireGrant(assentry), async (req, res) => {
  const profile = await assentry.getProfile(req.assentryCredential!, ["name", "email"]);
  res.json({ account: profile.profile });
});
```

Or the raw HTTP contract the SDK wraps:

```bash
# 1. Partner verifies a credential the agent presented
curl -X POST http://localhost:4000/verify \
  -H "Content-Type: application/json" \
  -H "x-assentry-api-key: <partner api key>" \
  -d '{"credential":"<credential>"}'

# 2. Partner pulls only the consented profile fields
curl -X POST http://localhost:4000/profile \
  -H "Content-Type: application/json" \
  -H "x-assentry-api-key: <partner api key>" \
  -d '{"credential":"<credential>","fields":["name","email"]}'
```

## Running the tests

```bash
npm install
docker compose up -d postgres
npx prisma migrate dev
npm test                          # API test suite (vitest)
npm audit --omit=dev --audit-level=high
```

The same checks run on every push and pull request in
`.github/workflows/checks.yml`, together with a gitleaks scan of the whole git
history. `.github/workflows/codeql.yml` runs CodeQL static analysis over the
JavaScript and TypeScript, with the `security-extended` query set.

## Contributing, bugs and security

- **Get the code**: `git clone https://github.com/assentry/assentry.git`
- **Report a bug or request a change**: open an issue at
  https://github.com/assentry/assentry/issues
- **Contribute code**: read [CONTRIBUTING.md](CONTRIBUTING.md). Changes go in
  through pull requests against `main`, and new behaviour needs tests.
- **Report a vulnerability**: do not open a public issue. Follow
  [SECURITY.md](SECURITY.md), which uses GitHub's private reporting.

## Licence

MIT. See [LICENSE](LICENSE).
