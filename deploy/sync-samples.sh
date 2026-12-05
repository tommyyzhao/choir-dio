#!/bin/sh
# Thin compatibility wrapper — delegates to native Bun implementation.
exec bun "$(dirname "$0")/sync-samples.ts" "$@"
