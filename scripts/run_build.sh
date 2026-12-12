#!/usr/bin/env bash
# IPL Matchup Lab — silent background build runner (ProductLab-Builder)
# Invoked via: nohup bash scripts/run_build.sh > build.log 2>&1 &
set -u
cd "$(dirname "$0")/.." || exit 1
PROJECT_DIR="$(pwd)"
STATE="$PROJECT_DIR/STATE.json"
EMAIL_PY="/home/ubuntu/.hermes/scripts/send_productlab_email.py"

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }

update_state() {
  # args: key=value pairs to set in STATE.json
  python3 - "$STATE" "$@" <<'PYEOF'
import json, sys
path = sys.argv[1]
with open(path) as f:
    s = json.load(f)
for kv in sys.argv[2:]:
    k, v = kv.split("=", 1)
    if v == "null":
        s[k] = None
    elif v in ("true", "false"):
        s[k] = (v == "true")
    else:
        s[k] = v
with open(path, "w") as f:
    json.dump(s, f, indent=2)
    f.write("\n")
print("STATE updated:", sys.argv[2:])
PYEOF
}

send_email() {
  local subject="$1"; local body="$2"; shift 2
  local attach_args=()
  for f in "$@"; do
    [ -f "$f" ] && attach_args+=(--attach "$f")
  done
  python3 "$EMAIL_PY" --subject "$subject" --body "$body" "${attach_args[@]}" || log "WARN: email failed"
}

pause_for_token_limit() {
  local reason="$1"
  log "PAUSING (token/rate limit): $reason"
  update_state "status=paused_token_limit" "next_step=resume_build_after_24h" "pause_reason=$reason"
  send_email "[ProductLab Builder] ipl-matchup-lab - Build PAUSED (token limit)" \
    "Build paused due to token/rate limits. STATE.json: status=paused_token_limit, next_step=resume_build_after_24h. Reason: $reason. A one-shot cron resume has been scheduled for 24h later (hermes -p builder cron add). Build log: build.log in ~/projects/ipl-matchup-lab/." \
    "$STATE"
  hermes -p builder cron add --name "ipl-matchup-lab-resume" --repeat 1 --deliver origin "24h" \
    "Resume the paused ipl-matchup-lab build: run bash ~/projects/ipl-matchup-lab/scripts/run_build.sh (it updates STATE.json, builds via opencode, verifies, pushes private GitHub, emails on completion). If STATE.json status is no longer paused_token_limit, do nothing and report that." \
    || log "WARN: cron resume scheduling failed"
  exit 1
}

update_state "status=building" "next_step=opencode_build"
log "Build started. Project: $PROJECT_DIR"

PROMPT="Implement v1 of ipl-matchup-lab per ARCHITECTURE.md (Option 1: vanilla Node.js http server + axios + lru-cache, no Express, no Docker, no build step) AND PREBUILD_VALIDATION.md. Read both files first. Mandatory fixes from validation: (B1) use over_no 0-based phases Powerplay 0-5, Middle 6-14, Death 15-19 (column 'over' does not exist); (B2) matches=COUNT(DISTINCT match_id); (B3) legal balls exclude wides/noballs (wides IS NULL AND noballs IS NULL) for balls/SR/economy denominators, bowler runs conceded includes attributable extras as documented; (B4) batter dismissals via player_dismissed=striker incl other_player_dismissed, bowler wickets exclude 'run out'; (B5) Q1 must filter striker AND bowler; (B6) seasons from SELECT DISTINCT season (strings like 2007/08); (B7) escape SQL single-quotes by doubling, validate season format, whitelist player names from /api/players. Endpoint: POST https://db-mcp.tigzig.com/v1/query/duckdb {sql, format:'json'} (PROJECT.md /api/v1/sql is WRONG). Response rows are arrays - map via columns. Pin axios and lru-cache exact-compatible versions (pick one lru-cache major, commit lockfile). lru-cache TTL is milliseconds (CACHE_TTL_SECONDS*1000). Concurrency semaphore max 2 with finally-release and axios timeout, generous queue timeout returning JSON 503. Static serving with path-traversal guard + MIME + 404. Frontend: pick ONE stack consistently (Alpine+Pico+Chart.js preferred; if Shoelace used, include it everywhere) - batter/bowler/season/analysis dropdowns, 5 analyses tables+charts, graceful empty-result handling, error JSON surfacing. Create: package.json, index.js, public/index.html, public/app.js, .gitignore (node_modules/, .env, build.log, caches), scripts/verify.sh (executable: node --check, npm test / node tests, regex secret scan, exit 0), and unit/smoke tests runnable without network mocks for cache TTL + semaphore. Run npm install. Do NOT git init/push - the runner handles that."

MODELS=("opencode/deepseek-v4.1-flash-free" "opencode/beam-free" "nvidia/deepseek-ai/deepseek-v4.1-flash")
BUILD_OK=0
LAST_ERR=""
for MODEL in "${MODELS[@]}"; do
  log "Trying opencode model: $MODEL"
  if /home/ubuntu/.local/bin/opencode run -m "$MODEL" "$PROMPT" 2>&1 | tee -a build-opencode.log; then
    if [ -f package.json ]; then BUILD_OK=1; log "opencode succeeded with $MODEL"; break; fi
    LAST_ERR="opencode exited 0 but no package.json"
  else
    LAST_ERR="opencode failed with $MODEL (see build-opencode.log)"
  fi
  log "Model $MODEL did not produce a build: $LAST_ERR"
done

if [ "$BUILD_OK" != "1" ]; then
  pause_for_token_limit "$LAST_ERR"
fi

# Fallback minimal verify.sh if opencode did not create one
if [ ! -f scripts/verify.sh ]; then
  log "verify.sh missing - creating fallback"
  mkdir -p scripts
  cat > scripts/verify.sh <<'VEOF'
#!/usr/bin/env bash
set -u
fail=0
node --check index.js || fail=1
if [ -f tests/smoke.test.js ]; then node tests/smoke.test.js || fail=1; fi
if grep -RInE "(api[_-]?key|password|secret|token)\s*[:=]\s*['\"][A-Za-z0-9_\-]{8,}['\"]" --exclude-dir=node_modules --exclude-dir=.git . ; then echo "SECRET SCAN FAILED"; fail=1; fi
exit $fail
VEOF
  chmod +x scripts/verify.sh
fi

update_state "status=building" "next_step=verify_script"
chmod +x scripts/verify.sh
log "Running scripts/verify.sh"
if ! bash scripts/verify.sh 2>&1 | tee -a verify.log; then
  update_state "status=build_failed_verify" "next_step=fix_verify_failures"
  send_email "[ProductLab Builder] ipl-matchup-lab - Verify FAILED" \
    "Build ran but scripts/verify.sh failed. STATE.json: status=build_failed_verify, next_step=fix_verify_failures. See verify.log / build.log in ~/projects/ipl-matchup-lab/. No push was made." \
    "$STATE"
  exit 1
fi
log "verify.sh passed"

update_state "status=building" "next_step=github_push"
log "Git commit + private GitHub push"
[ -d .git ] || git init -b main
if [ ! -f .gitignore ]; then
  cat > .gitignore <<'GEOF'
node_modules/
.env
build.log
build-opencode.log
verify.log
__pycache__/
*.py[cod]
.pytest_cache/
.mypy_cache/
.ruff_cache/
GEOF
fi
git add .
git status --short
if ! git diff --cached --quiet; then
  git commit -m "feat: initial v1 build" || log "WARN: git commit failed"
fi
if git remote get-url origin >/dev/null 2>&1; then
  git push -u origin main 2>&1 | tee -a push.log || { log "ERROR: git push failed"; exit 1; }
else
  gh repo create ipl-matchup-lab --private --source=. --remote=origin --push 2>&1 | tee -a push.log || { log "ERROR: gh repo create/push failed"; exit 1; }
fi
REPO_URL="$(gh repo view --json url -q .url 2>/dev/null || echo '')"
log "GitHub repo: $REPO_URL"

update_state "phase=qa" "assigned_role=reviewer" "status=ready_for_qa" "next_step=run_qa_review" "github_repo=$REPO_URL"
log "Build complete. STATE.json -> ready_for_qa"

send_email "[ProductLab Builder] ipl-matchup-lab - Build Complete, Ready for QA" \
  "Build complete and verified: scripts/verify.sh passed, clean git commit on main, private GitHub push done. GitHub: $REPO_URL. STATE.json: phase=qa, assigned_role=reviewer, status=ready_for_qa, next_step=run_qa_review. Next action: Ashish review with ProductLab-Reviewer in #qa-review. Logs: build.log, verify.log, push.log in ~/projects/ipl-matchup-lab/." \
  "$STATE" "package.json" "scripts/verify.sh"

log "DONE - ready_for_qa"
