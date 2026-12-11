#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

node scripts/generate.mjs

if git diff --quiet -- data/dashboard.json; then
  echo "No dashboard data changes to commit."
  exit 0
fi

STAMP="$(TZ=America/Chicago date '+%Y-%m-%d %H:%M %Z')"
git add data/dashboard.json
git commit -m "chore: refresh agent dashboard ($STAMP)"
git push origin main
echo "Dashboard refreshed and pushed at $STAMP."
