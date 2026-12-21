# Security policy

Assentry decides whether an AI agent may act for a person. A flaw here can let
an agent act without that person's permission, so security reports are taken
seriously and answered.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Report it privately through GitHub:

1. Go to https://github.com/assentry/assentry/security/advisories/new
2. Describe the problem and how to reproduce it.

Only the maintainers can read a report sent this way. GitHub does not show it
publicly unless and until an advisory is published.

If you cannot use GitHub, open a public issue saying only that you have a
security report and asking how to send it. Put no details in it.

## What to expect

- **First reply within 14 days**, usually sooner. The reply confirms the report
  was received and says whether it is being treated as a vulnerability.
- An assessment of severity and a planned fix, or an explanation of why the
  behaviour is intended.
- Credit in the advisory, if you want it. Say so in the report.
- A public advisory once a fix is released, or once we agree the issue is not
  exploitable.

Assentry is a small project. The fastest honest answer is better than a slow
polished one, so expect short replies.

## What is in scope

The code in this repository: the API, the consent and OAuth flows, credential
signing and verification, the remote MCP server, profile disclosure, account
linking, session handling and the developer console.

Reports about the deployed service at assentry.io are in scope where they come
from this code.

## What is out of scope

- Reports produced only by an automated scanner, with no explanation of how the
  finding can actually be exploited here.
- Missing hardening that no one can exploit, such as an absent header on a
  response that carries nothing sensitive.
- Vulnerabilities in a dependency that Assentry does not reach. CI already runs
  `npm audit` at the high level on every push.
- Denial of service by sending very large amounts of traffic.
- Social engineering of the maintainers.

## Supported versions

Assentry is early software with a single deployed version. Fixes go onto `main`
and are deployed from there. There are no maintained older branches.
