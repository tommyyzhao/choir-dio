#!/bin/sh
# One command from committed HEAD to verified live on https://spchoir.tz.mt:
#   sh deploy/ship.sh [--migrate] [--sync-samples] [--e2e] [--allow-branch]
# Refuses a dirty tree so what ships matches committed HEAD byte-for-byte.
# Overlaps git push with edge go-live stability polling (8x 0.5s apart) so GitHub Actions deploy skips in ~2s.
set -eu
cd "$(dirname "$0")/.."

PROD_URL=${CHOIR_DIO_PRODUCTION_URL:-https://spchoir.tz.mt}
PROD_URL=${PROD_URL%/}

force_migrate=0
force_samples=0
run_e2e=0
allow_branch=0

for arg in "$@"; do
  case "$arg" in
    --migrate) force_migrate=1 ;;
    --sync-samples) force_samples=1 ;;
    --e2e) run_e2e=1 ;;
    --allow-branch) allow_branch=1 ;;
    -h|--help)
      echo "Usage: sh deploy/ship.sh [--migrate] [--sync-samples] [--e2e] [--allow-branch]"
      exit 0
      ;;
    *)
      echo "ship: unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

[ -z "$(git status --porcelain)" ] || { echo "ship: commit or stash first (working tree is dirty)" >&2; exit 1; }

branch=$(git rev-parse --abbrev-ref HEAD)
if [ "$allow_branch" != 1 ] && [ "$branch" != "main" ]; then
  echo "ship: on branch '$branch'; switch to main or pass --allow-branch" >&2
  exit 1
fi

command -v baml >/dev/null 2>&1 || { echo "ship: baml CLI not found on PATH" >&2; exit 1; }
[ -x ./node_modules/.bin/wrangler ] || { echo "ship: dependencies missing (run pnpm install)" >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
t0=$(date +%s)

SHA=$(git rev-parse HEAD)
SHORT_SHA=$(git rev-parse --short HEAD)

# Probe currently live revision in the background while verification runs (0ms critical-path cost).
curl -fsS --max-time 4 "${PROD_URL}/api/health" > "$tmp/live-before.json" 2>/dev/null & live_probe=$!

# Run fast 2-phase checks + client build + budget once.
t_checks0=$(date +%s)
sh deploy/check.sh
if [ "$run_e2e" = 1 ]; then
  ./node_modules/.bin/wrangler d1 migrations apply DB --local --force > "$tmp/e2e-prep.log" 2>&1 || { cat "$tmp/e2e-prep.log" >&2; exit 1; }
  ./node_modules/.bin/tsx tools/choir-ingest/cli.ts publish fixtures --service "Advent 2" --date 2026-12-06 --current --local > "$tmp/e2e-seed.log" 2>&1 || { cat "$tmp/e2e-seed.log" >&2; exit 1; }
  ./node_modules/.bin/playwright test
fi
checks_s=$(($(date +%s) - t_checks0))

# Determine base commit currently live (or upstream) to skip unchanged migrations / immutable samples.
wait "$live_probe" 2>/dev/null || true
DIFF_BASE=""
if [ -s "$tmp/live-before.json" ]; then
  LIVE_REV=$(sed -n 's/.*"rev":"\([^"]*\)".*/\1/p' "$tmp/live-before.json")
  if [ -n "$LIVE_REV" ] && git cat-file -e "${LIVE_REV}^{commit}" 2>/dev/null; then
    DIFF_BASE=$LIVE_REV
  fi
fi
if [ -z "$DIFF_BASE" ]; then
  DIFF_BASE=$(git rev-parse --verify -q '@{u}' 2>/dev/null || git rev-parse --verify -q origin/main 2>/dev/null || true)
fi

need_migrate=$force_migrate
need_samples=$force_samples
if [ -z "$DIFF_BASE" ]; then
  need_migrate=1
  need_samples=1
else
  if [ "$need_migrate" = 0 ] && [ -n "$(git diff --name-only "$DIFF_BASE" HEAD -- migrations/)" ]; then
    need_migrate=1
  fi
  if [ "$need_samples" = 0 ] && [ -n "$(git diff --name-only "$DIFF_BASE" HEAD -- public/samples/)" ]; then
    need_samples=1
  fi
fi

t_deploy0=$(date +%s)
if [ "$need_migrate" = 1 ]; then
  echo "ship: applying remote D1 migrations..."
  ./node_modules/.bin/wrangler d1 migrations apply DB --remote --force > "$tmp/d1.log" 2>&1 || { cat "$tmp/d1.log" >&2; exit 1; }
fi

if [ "$need_samples" = 1 ]; then
  echo "ship: syncing public/samples to R2..."
  sh deploy/sync-samples.sh > "$tmp/samples.log" 2>&1 || { cat "$tmp/samples.log" >&2; exit 1; }
fi

if ! ./node_modules/.bin/wrangler deploy --var "BUILD_SHA:${SHA}" > "$tmp/deploy.log" 2>&1; then
  if grep -q 'Authentication error \[code: 10000\]' "$tmp/deploy.log"; then
    echo "ship: Wrangler OAuth token refreshed mid-upload, retrying deploy once..."
    ./node_modules/.bin/wrangler deploy --var "BUILD_SHA:${SHA}" > "$tmp/deploy.log" 2>&1 || { cat "$tmp/deploy.log" >&2; exit 1; }
  else
    cat "$tmp/deploy.log" >&2
    exit 1
  fi
fi
deploy_s=$(($(date +%s) - t_deploy0))

# Push to origin AFTER Worker upload so GitHub Actions sees rev == github.sha and skips deploy in ~2s,
# overlapping the ~1.7s git push completely inside the ~4s edge stability verification.
t_verify0=$(date +%s)
git push -q origin HEAD > "$tmp/push.log" 2>&1 & push_pid=$!

verify_ok=1
sh deploy/verify-live.sh "$PROD_URL" "$SHA" dist/client/index.html || verify_ok=0
push_ok=1
wait "$push_pid" || push_ok=0

if [ "$verify_ok" = 0 ]; then
  [ "$push_ok" = 0 ] && cat "$tmp/push.log" >&2
  exit 1
fi
if [ "$push_ok" = 0 ]; then
  cat "$tmp/push.log" >&2
  echo "ship: live at ${PROD_URL}, but git push failed" >&2
  exit 1
fi

verify_s=$(($(date +%s) - t_verify0))
total_s=$(($(date +%s) - t0))
echo "ship: live at ${PROD_URL} (${SHORT_SHA}, checks ${checks_s}s, deploy ${deploy_s}s, verify+push ${verify_s}s, total ${total_s}s)"
