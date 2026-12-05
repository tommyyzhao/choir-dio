#!/bin/sh
# Confirm Cloudflare edge has switched stably past flip-back (~3s window measured on edge).
# Usage: sh deploy/verify-live.sh [base_url] [expected_sha] [index_html_path]
set -eu
cd "$(dirname "$0")/.."

BASE_URL=${1:-${CHOIR_DIO_PRODUCTION_URL:-https://spchoir.tz.mt}}
BASE_URL=${BASE_URL%/}
WANT_SHA=${2:-$(git rev-parse HEAD)}
INDEX_HTML=${3:-dist/client/index.html}

[ -f "$INDEX_HTML" ] || { echo "verify-live: missing $INDEX_HTML" >&2; exit 1; }

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -c1-64
  else
    shasum -a 256 < "$1" | cut -c1-64
  fi
}

curl_fetch() {
  if curl -fsS --max-time 6 -H 'Cache-Control: no-cache' "$1" -o "$2" 2>/dev/null; then
    return 0
  else
    rc=$?
  fi
  [ "$rc" = 6 ] && curl -fsS --max-time 6 --doh-url https://1.1.1.1/dns-query -H 'Cache-Control: no-cache' "$1" -o "$2" 2>/dev/null
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

want_html=$(sha256_file "$INDEX_HTML")
ok=0
i=0
last_html="none"
last_health="none"

while [ "$ok" -lt 8 ]; do
  i=$((i + 1))
  if [ "$i" -gt 120 ]; then
    echo "verify-live: timed out waiting for stable build ${WANT_SHA} at ${BASE_URL}" >&2
    echo "verify-live: expected html=${want_html}, last html=${last_html}" >&2
    echo "verify-live: last /api/health=${last_health}" >&2
    exit 1
  fi

  rm -f "$tmp/html" "$tmp/health"
  curl_fetch "${BASE_URL}/?ship=${i}_$$" "$tmp/html" & p_html=$!
  curl_fetch "${BASE_URL}/api/health?ship=${i}_$$" "$tmp/health" & p_health=$!

  fetched=1
  wait "$p_html" || fetched=0
  wait "$p_health" || fetched=0

  if [ "$fetched" = 1 ]; then
    got_html=$(sha256_file "$tmp/html")
    got_health=$(tr -d '[:space:]' < "$tmp/health")
    last_html=$got_html
    last_health=$got_health
    case "$got_health" in
      *'"ok":true'*'"rev":"'"$WANT_SHA"'"'*|*'"rev":"'"$WANT_SHA"'"'*'"ok":true'*) health_ok=1 ;;
      *) health_ok=0 ;;
    esac
    if [ "$got_html" = "$want_html" ] && [ "$health_ok" = 1 ]; then
      ok=$((ok + 1))
    else
      ok=0
    fi
  else
    ok=0
  fi

  if [ "$ok" -lt 8 ]; then
    sleep 0.5
  fi
done

echo "verify-live: confirmed 8/8 polls at ${BASE_URL} (${WANT_SHA})"
