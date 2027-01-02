#!/usr/bin/env bash
# SPDX-License-Identifier: MIT OR Apache-2.0
# Copyright (c) lapoule.dev
#
# Builds the web package: `tuile-viewer` for wasm32, as a `cdylib`, and its
# JavaScript bindings beside this script, under `wasm/`, with the sky's data
# the module asks its server for under `sky/`.
#
#   packages/tuile-viewer/build.sh            # what ships: profile `web`, wasm-opt
#   packages/tuile-viewer/build.sh --dev      # unoptimised, with debug info
#
# The crate's manifest stays `rlib` only: native builds do not link a
# library they never load. `cargo rustc --crate-type cdylib` asks for the
# cdylib here, for this one build. The bindings come from `wasm-bindgen` at
# exactly the version in Cargo.lock, which it refuses to work without. A
# release build also needs Binaryen's `wasm-opt`.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
profile=web
if [[ "${1:-}" == "--dev" ]]; then
  profile=dev
fi
dir=$([[ $profile == dev ]] && echo debug || echo web)

wanted="$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/version = |"/, ""); print; exit }' "$root/Cargo.lock")"
have="$(wasm-bindgen --version 2>/dev/null | awk '{ print $2 }')"
if [[ "$have" != "$wanted" ]]; then
  echo "wasm-bindgen $wanted is needed (found ${have:-none}):" >&2
  echo "  cargo install wasm-bindgen-cli --version $wanted --locked" >&2
  exit 1
fi

# Before the minutes of compilation, not after.
if [[ $profile == web ]] && ! command -v wasm-opt >/dev/null; then
  echo "wasm-opt is needed (Binaryen): https://github.com/WebAssembly/binaryen/releases" >&2
  exit 1
fi

cd "$root"
# The stack, 4 MiB in place of the linker's 1 MiB, which is not enough: the
# engine's budget meter alone takes 290 KiB of it in one frame, and the tile
# worker above it 480 KiB. Past the end the module reads outside its memory,
# the worker never answers and no ground is drawn.
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}" cargo rustc -p tuile-viewer --lib \
  --profile "$profile" --target wasm32-unknown-unknown --crate-type cdylib \
  -- -C link-arg=-zstack-size=4194304

# The sky's data, which a wasm build does not hold, under the names this
# build asks for.
rm -rf "$here/sky"
CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}" cargo run -p tuile-sky-export -- "$here/sky"

rm -rf "$here/wasm"
wasm-bindgen --target web --out-dir "$here/wasm" --out-name tuile_viewer \
  "${CARGO_TARGET_DIR:-$root/target}/wasm32-unknown-unknown/$dir/tuile_viewer.wasm"
# The names of the functions are a quarter of what is left, and `--strip-debug`
# drops them.
if [[ $profile == web ]]; then
  wasm-opt -O3 --strip-debug --strip-producers \
    "$here/wasm/tuile_viewer_bg.wasm" -o "$here/wasm/tuile_viewer_bg.opt"
  mv "$here/wasm/tuile_viewer_bg.opt" "$here/wasm/tuile_viewer_bg.wasm"
fi
echo "built $(du -h "$here/wasm/tuile_viewer_bg.wasm" | cut -f1) into $here/wasm"
