#!/bin/sh
# Builds every WASM file. `check` only says whether that was done since the last change.
set -eu
cd "$(dirname "$0")"

# All sources and what they were built to, as one number.
stamp() {
  cat build.sh Cargo.lock Cargo.toml */Cargo.toml */*.rs */src/*.rs ../src/web/*.wasm ../src/web/*/*.wasm \
    ../tools/rules.wasm | shasum -a 256
}
if [ "${1-}" = check ]; then
  stamp | cmp -s - built && exit
  echo "The WASM files are not from this source: bun run wasm" >&2
  exit 1
fi

# The nightly compiler can leave out what a crash would say.
wasm() { # folder, extra flags, crates
  dir=target/$1 flags=$2
  shift 2
  RUSTFLAGS="-C link-arg=-zstack-size=131072 -Z unstable-options -C panic=immediate-abort \
    -Z location-detail=none $flags" \
    cargo +nightly-2026-08-15 build --quiet --release --locked --target wasm32-unknown-unknown --target-dir "$dir" \
    -Z build-std=std,panic_abort -Z build-std-features=optimize_for_size "$@"
}
# A running dev server reads these files at once: replace them whole, and only if they changed.
place() { # folder, crate, to, level
  out=target/$1-$2.wasm
  # The others are for browsers without SIMD.
  if [ "$1" = simd ]; then set -- "$@" --enable-simd; fi
  wasm-opt "$4" --mvp-features ${5-} --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
    --enable-mutable-globals --enable-multivalue "target/$1/wasm32-unknown-unknown/release/$2.wasm" -o "$out"
  chmod 644 "$out"
  cmp -s "$out" "$3" || mv "$out" "$3"
}

# SIMD halves the cost of sound, and older iPads without it must still work.
wasm plain "" -p app -p rules -p mixer -p yin & plain=$!
wasm simd "-C target-feature=+simd128" -p mixer -p yin & simd=$!
wait $plain
wait $simd

jobs=
place plain app ../src/web/app.wasm -Oz & jobs="$jobs $!"
place plain rules ../tools/rules.wasm -Oz & jobs="$jobs $!"
place simd mixer ../src/web/audio/mixer.wasm -O3 & jobs="$jobs $!"
place plain mixer ../src/web/audio/mixer-plain.wasm -O3 & jobs="$jobs $!"
place simd yin ../src/web/pitch/yin.wasm -O3 & jobs="$jobs $!"
place plain yin ../src/web/pitch/yin-plain.wasm -O3 & jobs="$jobs $!"
for job in $jobs; do wait "$job"; done
stamp > built
