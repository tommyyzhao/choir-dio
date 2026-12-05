#!/bin/sh
# Parallel R2 upload of immutable synthesized audio samples (choir-dio-assets/samples/*).
# Only invoke when public/samples/ changes or forced via --sync-samples / workflow_dispatch.
set -eu
cd "$(dirname "$0")/.."

if [ ! -d public/samples ]; then
  echo "sync-samples: no public/samples directory, skipping."
  exit 0
fi

[ -x ./node_modules/.bin/wrangler ] || { echo "sync-samples: wrangler missing (run pnpm install)" >&2; exit 1; }

find public/samples -type f -print0 | LC_ALL=C sort -z | xargs -0 -P 8 -n 1 sh -c '
  file=$1
  rel=${file#public/samples/}
  ct=application/octet-stream
  case "$file" in
    *.m4a) ct=audio/mp4 ;;
    *.json) ct=application/json ;;
  esac
  exec ./node_modules/.bin/wrangler r2 object put "choir-dio-assets/samples/${rel}" \
    --file "$file" \
    --content-type "$ct" \
    --cache-control "public, max-age=31536000, immutable" \
    --remote
' _
