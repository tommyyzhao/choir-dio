#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p .local/dsp
rustc --edition=2021 -O --test dsp/yin.rs -o .local/dsp/yin-test
.local/dsp/yin-test
rustc --edition=2021 -O -C debug-assertions=on --test dsp/mixer.rs -o .local/dsp/mixer-test
.local/dsp/mixer-test

# Two builds of each: SIMD halves the cost, and older iPads without it must still work.
yin() {
  rustc --edition=2021 -O -C codegen-units=1 -C panic=abort -C lto=fat -C strip=symbols \
    --crate-type=cdylib --target wasm32-unknown-unknown $2 \
    -C link-arg=-zstack-size=65536 -C link-arg=--initial-memory=196608 \
    -C link-arg=--max-memory=196608 dsp/yin.rs -o "src/web/pitch/$1.wasm"
  chmod 644 "src/web/pitch/$1.wasm"
}
yin yin "-C target-feature=+simd128"
yin yin-plain ""
# The mixer also needs wasm-opt, which the CI machine does not have.
[ "${1-}" = yin ] && exit

mixer() {
  rustc --edition=2021 -C opt-level=3 -C codegen-units=1 -C panic=abort -C lto=fat -C strip=symbols \
    --crate-type=cdylib --target wasm32-unknown-unknown -C link-arg=-zstack-size=65536 $2 \
    dsp/mixer.rs -o ".local/dsp/$1.wasm"
  wasm-opt -O3 --enable-simd --enable-bulk-memory --enable-nontrapping-float-to-int \
    --enable-sign-ext --enable-mutable-globals ".local/dsp/$1.wasm" -o "src/web/audio/$1.wasm"
  chmod 644 "src/web/audio/$1.wasm"
}
mixer mixer "-C target-feature=+simd128" & simd=$!
mixer mixer-plain "" & plain=$!
wait $simd
wait $plain
