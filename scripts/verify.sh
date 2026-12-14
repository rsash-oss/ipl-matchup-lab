#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "[verify] syntax checks"
node --check server.js
node --check public/app.js
node --check public/data-client.js
node --check public/format.js
node --check scripts/build-data.mjs
node --check scripts/sql.mjs
node --check scripts/sync-docs.mjs
for test_file in tests/*.js; do
  node --check "$test_file"
done

echo "[verify] dependency lockfile present"
test -f package-lock.json

echo "[verify] docs/ generated from public/ (diff must be empty)"
if [ -d docs ]; then
  diff -rq public docs >/dev/null || { echo "[verify] docs/ out of sync with public/ (run npm run sync:docs)" >&2; exit 1; }
else
  echo "[verify] docs/ missing (run npm run sync:docs)" >&2
  exit 1
fi

echo "[verify] unit + smoke tests"
npm test

echo "[verify] secret scan"
SECRET_REGEX='(AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{36}|xox[baprs]-[A-Za-z0-9-]{10,}|(password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)[[:space:]]*[:=][[:space:]]*[^[:space:]]{6,})'
if grep -rInE "$SECRET_REGEX" \
  --exclude-dir=node_modules \
  --exclude-dir=.git \
  --exclude=package-lock.json \
  --exclude=build.log \
  .; then
  echo "[verify] potential secret detected" >&2
  exit 1
fi

echo "[verify] OK"
exit 0
