#!/usr/bin/env bash
# SPDX-License-Identifier: MIT OR Apache-2.0
# Copyright (c) lapoule.dev
#
# Moves the engine to one revision of lapoule-dev/tuile: every engine line of
# Cargo.toml at once, then the lockfile.
#
#   scripts/bump-engine.sh <revision>     # a full 40-character commit id
#
# The engine's `[patch]` entries for crates.io (the forks) are not moved by
# this: when the engine changes one, copy its line here.
set -euo pipefail
cd "$(dirname "$0")/.."
rev="${1:?usage: scripts/bump-engine.sh <40-character revision>}"
[[ "$rev" =~ ^[0-9a-f]{40}$ ]] || { echo "not a full commit id: $rev" >&2; exit 2; }
sed -i.bak -E "s#(git = \"https://github.com/lapoule-dev/tuile\", rev = \")[0-9a-f]{40}\"#\1$rev\"#" Cargo.toml
rm Cargo.toml.bak
cargo metadata --format-version 1 >/dev/null
echo "engine at $rev"
