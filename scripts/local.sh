#!/usr/bin/env bash
# Runs all of Assentry on this computer: the database, the API and the website.
# Nothing is deployed, and nothing here talks to the live site.
#
#   npm run local
#
# Website: http://localhost:3000   API: http://localhost:4000
# Verification codes are printed in this terminal instead of being emailed.
# Press Ctrl+C to stop everything (the database keeps its data for next time).
set -euo pipefail
cd "$(dirname "$0")/.."

if ! docker info >/dev/null 2>&1; then
  echo "Docker isn't running. Open Docker Desktop, wait for it to start, then run this again."
  exit 1
fi

[ -f .env ] || { cp .env.example .env; echo "Created .env from .env.example"; }

# A fixed project name, so every checkout shares one local database.
docker compose -p assentry up -d postgres
until docker compose -p assentry exec -T postgres pg_isready -U assentry >/dev/null 2>&1; do sleep 1; done

[ -d node_modules ] || npm install
[ -d frontend/node_modules ] || (cd frontend && npm install)

npx prisma migrate deploy
npx prisma generate >/dev/null

export FILE_STORAGE_DIR="${FILE_STORAGE_DIR:-.uploads}"
export NEXT_PUBLIC_API_BASE_URL="http://localhost:4000"
export WEB_BASE_URL="http://localhost:3000"

trap 'kill 0' EXIT
npm run dev &
(cd frontend && npm run dev) &

echo ""
echo "Assentry is starting on this computer:"
echo "  Website  http://localhost:3000"
echo "  API      http://localhost:4000"
echo ""
wait
