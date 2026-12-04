#!/usr/bin/env bash
set -euo pipefail

DB_NAME="choir-dio-db"
BUCKET_NAME="choir-dio-assets"
WRANGLER_CONFIG="wrangler.jsonc"
APPLY_REMOTE_MIGRATIONS="false"

for arg in "$@"; do
  case "$arg" in
    --migrate)
      APPLY_REMOTE_MIGRATIONS="true"
      ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/bootstrap-cf.sh [--migrate]

Idempotently ensures Cloudflare D1 (choir-dio-db) and R2 (choir-dio-assets)
exist for choir-dio, checks wrangler.jsonc database_id, and prints secret,
sample-sync, and fixture-seeding commands.

Options:
  --migrate   Apply D1 migrations to DB --remote after provisioning
  -h, --help  Show this help text
EOF
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

echo "==> Checking Cloudflare Wrangler authentication..."
pnpm exec wrangler whoami

echo ""
echo "==> Ensuring D1 database '${DB_NAME}' exists..."
D1_LIST_JSON="$(pnpm exec wrangler d1 list --json)"
DB_UUID="$(
  node -e '
    const list = JSON.parse(process.argv[1]);
    const match = Array.isArray(list) ? list.find((d) => d.name === process.argv[2]) : null;
    if (match && match.uuid) process.stdout.write(String(match.uuid));
  ' "${D1_LIST_JSON}" "${DB_NAME}"
)"

if [[ -z "${DB_UUID}" ]]; then
  echo "Creating D1 database '${DB_NAME}'..."
  pnpm exec wrangler d1 create "${DB_NAME}"
  D1_LIST_JSON="$(pnpm exec wrangler d1 list --json)"
  DB_UUID="$(
    node -e '
      const list = JSON.parse(process.argv[1]);
      const match = Array.isArray(list) ? list.find((d) => d.name === process.argv[2]) : null;
      if (match && match.uuid) process.stdout.write(String(match.uuid));
    ' "${D1_LIST_JSON}" "${DB_NAME}"
  )"
else
  echo "D1 database '${DB_NAME}' already exists (uuid: ${DB_UUID})."
fi

if [[ -f "${WRANGLER_CONFIG}" ]] && grep -q "00000000-0000-0000-0000-000000000000" "${WRANGLER_CONFIG}"; then
  echo ""
  echo "ACTION REQUIRED: Update d1_databases[0].database_id in ${WRANGLER_CONFIG}:"
  echo "  \"database_id\": \"${DB_UUID}\""
fi

echo ""
echo "==> Ensuring R2 bucket '${BUCKET_NAME}' exists..."
if pnpm exec wrangler r2 bucket info "${BUCKET_NAME}" >/dev/null 2>&1; then
  echo "R2 bucket '${BUCKET_NAME}' already exists."
else
  echo "Creating R2 bucket '${BUCKET_NAME}'..."
  pnpm exec wrangler r2 bucket create "${BUCKET_NAME}"
fi

if [[ "${APPLY_REMOTE_MIGRATIONS}" == "true" ]]; then
  echo ""
  echo "==> Applying remote D1 migrations..."
  pnpm exec wrangler d1 migrations apply DB --remote
fi

cat <<EOF

==> Next Setup Steps

1. Apply D1 schema migrations:
   # Remote (production):
   pnpm exec wrangler d1 migrations apply DB --remote
   # Local dev / E2E:
   pnpm exec wrangler d1 migrations apply DB --local --force

2. Configure Worker secrets:
   # Required for choir-ingest remote publishing:
   pnpm exec wrangler secret put ADMIN_PUBLISH_TOKEN

   # Optional — Email 6-digit OTP delivery via Resend:
   pnpm exec wrangler secret put RESEND_API_KEY
   pnpm exec wrangler secret put EMAIL_FROM

   # Optional — Google OAuth 2.0 PKCE sign-in:
   pnpm exec wrangler secret put GOOGLE_CLIENT_ID
   pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET
   pnpm exec wrangler secret put GOOGLE_REDIRECT_URI

3. Sync pre-generated audio samples (public/samples/*) to R2:
   for file in \$(find public/samples -type f | sort); do
     rel="\${file#public/samples/}"
     ct="application/octet-stream"
     case "\$file" in
       *.m4a) ct="audio/mp4" ;;
       *.json) ct="application/json" ;;
     esac
     pnpm exec wrangler r2 object put "${BUCKET_NAME}/samples/\${rel}" \\
       --file "\${file}" \\
       --content-type "\${ct}" \\
       --cache-control "public, max-age=31536000, immutable" \\
       --remote
   done

4. Verify & seed golden fixtures (or locally QA'd hymn JSONs):
   # Validate against BAML schema & musical invariants:
   pnpm ingest verify fixtures

   # Seed local Wrangler D1 + R2 for local dev / E2E:
   pnpm ingest publish fixtures --service "Advent 2" --date 2026-12-06 --current --local

   # Publish to deployed Cloudflare Worker:
   pnpm ingest publish fixtures --service "Advent 2" --date 2026-12-06 --current \\
     --url https://choir-dio.<your-subdomain>.workers.dev \\
     --token "<ADMIN_PUBLISH_TOKEN>"
EOF
