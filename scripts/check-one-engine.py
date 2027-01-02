#!/usr/bin/env python3
# SPDX-License-Identifier: MIT OR Apache-2.0
# Copyright (c) lapoule.dev
"""Fail when the dependency graph holds the same crate of the project twice.

    cargo metadata --format-version 1 | scripts/check-one-engine.py

The viewer depends on the engine, on the sources and on the film, and each of
the last two pins the engine itself. Two engine revisions resolve without a
word and give two engines in one build. Standard library only.
"""

import json
import sys


def duplicates(metadata):
    """The `tuile-*` package names the graph holds more than once, with their sources."""
    sources = {}
    for package in metadata["packages"]:
        if package["name"].startswith("tuile-"):
            sources.setdefault(package["name"], []).append(package["source"] or "this workspace")
    return {name: sorted(found) for name, found in sources.items() if len(found) > 1}


def main():
    found = duplicates(json.load(sys.stdin))
    for name, sources in sorted(found.items()):
        print(f"{name} is in the graph {len(sources)} times:", file=sys.stderr)
        for source in sources:
            print(f"    {source}", file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
