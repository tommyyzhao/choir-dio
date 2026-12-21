#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .local/dsp
rustc --edition=2021 -O --test dsp/yin.rs -o .local/dsp/yin-test
.local/dsp/yin-test
rustc --edition=2021 -O -C codegen-units=1 -C panic=abort -C lto=fat -C strip=symbols \
  --crate-type=cdylib --target wasm32-unknown-unknown -C target-feature=+simd128 \
  -C link-arg=-zstack-size=65536 -C link-arg=--initial-memory=131072 \
  -C link-arg=--max-memory=131072 dsp/yin.rs -o src/web/pitch/yin.wasm
chmod 644 src/web/pitch/yin.wasm
