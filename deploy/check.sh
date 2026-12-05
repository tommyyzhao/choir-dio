#!/bin/sh
# Fast 2-phase local/CI verification:
#   Phase 1 (fail-fast parallel): baml check+test | biome | tsc | vite build
#   Phase 2 (parallel):           vitest          | bundle budgets (+ optional wrangler dry-run)
# Pass --require-worker to also build & enforce Worker dry-run bundle size budget.
set -eu
cd "$(dirname "$0")/.."

require_worker=0
for arg in "$@"; do
  case "$arg" in
    --require-worker) require_worker=1 ;;
    -h|--help)
      echo "Usage: sh deploy/check.sh [--require-worker]"
      exit 0
      ;;
    *)
      echo "check: unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

command -v baml >/dev/null 2>&1 || { echo "check: baml CLI not found on PATH" >&2; exit 1; }
[ -x ./node_modules/.bin/vite ] || { echo "check: dependencies missing (run pnpm install)" >&2; exit 1; }

tmp=$(mktemp -d)
if [ "$require_worker" = 1 ]; then
  trap 'rm -rf "$tmp" .wrangler/dry-run' EXIT
else
  trap 'rm -rf "$tmp"' EXIT
fi
t0=$(date +%s)

# Regenerate BAML SDKs only when missing or stale relative to baml_src/ / baml.toml.
if [ ! -f src/gen/baml-web/baml_sdk/index.ts ] || \
   [ ! -f src/gen/baml-node/baml_sdk/index.ts ] || \
   [ -n "$(find baml_src baml.toml -type f -newer src/gen/baml-web/baml_sdk/index.ts 2>/dev/null | head -n 1)" ]; then
  baml generate > "$tmp/baml-gen.log" 2>&1 || { cat "$tmp/baml-gen.log" >&2; exit 1; }
fi

run_wait() {
  fail=0
  for name in "$@"; do
    eval "pid=\$pid_$name"
    if ! wait "$pid"; then
      fail=1
      echo "=== FAIL $name ===" >&2
      cat "$tmp/$name.log" >&2
    fi
  done
  [ "$fail" = 0 ]
}

# Phase 1: fast checks + client build in parallel (~0.6s locally).
(baml check && baml test) > "$tmp/baml.log" 2>&1 & pid_baml=$!
./node_modules/.bin/biome check . > "$tmp/biome.log" 2>&1 & pid_biome=$!
./node_modules/.bin/tsc --noEmit > "$tmp/tsc.log" 2>&1 & pid_tsc=$!
./node_modules/.bin/vite build > "$tmp/vite.log" 2>&1 & pid_vite=$!

run_wait baml biome tsc vite || exit 1

# Phase 2: Vitest suite + bundle budget check in parallel (no dist/client race).
./node_modules/.bin/vitest run > "$tmp/vitest.log" 2>&1 & pid_vitest=$!
if [ "$require_worker" = 1 ]; then
  (
    rm -rf .wrangler/dry-run &&
    ./node_modules/.bin/wrangler deploy --dry-run --outdir .wrangler/dry-run &&
    ./node_modules/.bin/tsx scripts/check-bundle-size.ts --require-worker
  ) > "$tmp/budget.log" 2>&1 & pid_budget=$!
else
  ./node_modules/.bin/tsx scripts/check-bundle-size.ts --client-only > "$tmp/budget.log" 2>&1 & pid_budget=$!
fi

run_wait vitest budget || exit 1

cat "$tmp/budget.log"
echo "check: all passed ($(($(date +%s) - t0))s)"
