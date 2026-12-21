# Contributing to Assentry

Thanks for looking. Assentry is MIT licensed and contributions are welcome.

## How to report a bug or ask for a change

Open an issue: https://github.com/assentry/assentry/issues

Please say what you expected, what happened instead, and how to reproduce it.
For anything security related, do not open a public issue. Follow
[SECURITY.md](SECURITY.md) instead.

## How to contribute code

1. Fork the repository and create a branch off `main`.
2. Make your change.
3. Open a pull request against `main`.

Every change goes in through a pull request, including changes by the
maintainer. Pull requests are reviewed before they are merged.

## What a change needs before it can be merged

- **The checks must pass.** `.github/workflows/checks.yml` runs the API tests,
  builds the website, checks dependencies with `npm audit`, and scans the whole
  git history for committed secrets with gitleaks.
- **New behaviour needs tests.** When a pull request adds or changes what the
  software does, it must add tests for that behaviour to the automated suite in
  `test/`. A change that alters behaviour and adds no test will be asked for one.
- **TypeScript must stay strict.** `tsconfig.json` sets `strict: true` and the
  build fails on type errors. Do not turn checks off to make a change compile.
- **No secrets in the repository.** Configuration goes in `.env`, which is
  gitignored. Add any new variable to `.env.example` with an empty value.
- **Keep the style of the code around you.** There is no separate style guide.

## Running the tests

```bash
npm install
docker compose up -d postgres
npx prisma migrate dev
npm test
```

The website has its own checks:

```bash
cd frontend && npm install && npx tsc --noEmit && npm run build
```

## Design documents

Read `ARCHITECTURE.md` for how the parts fit together and `THREAT_MODEL.md` for
what Assentry is defending against, before proposing a change to how
authorisation, consent or verification work.
