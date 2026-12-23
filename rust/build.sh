#!/bin/sh
set -eu
cd "$(dirname "$0")"

# A running dev server reads these files at once: replace them whole, and only if they changed.
place() {
  chmod 644 "$1"
  cmp -s "$1" "$2" || mv "$1" "$2"
}

cargo build --release --locked --target wasm32-unknown-unknown
wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
  target/wasm32-unknown-unknown/release/choir.wasm -o target/rules.wasm
place target/rules.wasm ../src/worker/rules.wasm

# The page. The nightly compiler can leave out what a crash would say, a tenth of the download.
RUSTFLAGS="-C link-arg=-zstack-size=131072 -Z unstable-options -C panic=immediate-abort \
  -Z location-detail=none -Z fmt-debug=none" \
  cargo +nightly-2026-08-15 build --release --locked --manifest-path app/Cargo.toml \
  --target wasm32-unknown-unknown -Z build-std=std,panic_abort \
  -Z build-std-features=optimize_for_size --target-dir app/target/small
wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
  --enable-multivalue app/target/small/wasm32-unknown-unknown/release/app.wasm -o app/target/app.wasm
place app/target/app.wasm ../src/web/app.wasm
