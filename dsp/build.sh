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

rustc --edition=2021 -O -C debug-assertions=on --test dsp/mixer.rs -o .local/dsp/mixer-test
.local/dsp/mixer-test
# Two builds: SIMD halves the cost of the room, and older iPads without it must still play.
mixer() {
  rustc --edition=2021 -C opt-level=3 -C codegen-units=1 -C panic=abort -C lto=fat -C strip=symbols \
    --crate-type=cdylib --target wasm32-unknown-unknown -C link-arg=-zstack-size=65536 $2 \
    dsp/mixer.rs -o ".local/dsp/$1.wasm"
  wasm-opt -O3 --enable-simd --enable-bulk-memory --enable-nontrapping-float-to-int \
    --enable-sign-ext --enable-mutable-globals ".local/dsp/$1.wasm" -o "src/web/audio/$1.wasm"
  chmod 644 "src/web/audio/$1.wasm"
}
mixer mixer "-C target-feature=+simd128" &
mixer mixer-plain "" &
wait
