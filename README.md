<!-- SPDX-License-Identifier: MIT OR Apache-2.0 -->
<!-- Copyright (c) lapoule.dev -->

# tuile-viewer

The interactive globe viewer of [tuile](https://github.com/lapoule-dev/tuile),
an engine and server for OGC 3D Tiles in Rust: on the desktop, on a phone, in
a browser and in a terminal.

| Path | What it is |
|---|---|
| `crates/tuile-viewer` | The viewer as a library: window, camera, controls, steering, scripting |
| `crates/tuile-terminal` | The viewer drawn in a terminal |
| `crates/tuile-ui` | The on-screen widgets: navigation, panels, budget boards |
| `crates/tuile-viewer-bundle` | Packages the viewer as an application, and draws its icon |
| `examples/wgpu-viewer` | The application over the public connectors |
| `examples/departure` | The viewer over a cut relief, for the departure view: `cargo run --release -p tuile-departure` |
| `packages/tuile-viewer` | The package a web page imports |
| `examples/web-viewer`, `examples/web-viewer-vite` | Pages that use it |

The engine (geometry, terrain, imagery, renderer, scene language, film) lives
in `lapoule-dev/tuile`. The history of these directories before they moved here
came with them; a `#123` in one of those older commit messages is a pull
request of `lapoule-dev/tuile`.

## Running it

```bash
scripts/try-viewer.sh mac       # the macOS application
scripts/try-viewer.sh web       # the page, http://localhost:8091/examples/web-viewer/
scripts/try-viewer.sh ios       # the iOS simulator
scripts/try-viewer.sh android   # an emulator, or the phone on the cable
```

A token for the asset service goes in `.env` or `CESIUM_ION_TOKEN`; see the
engine's [docs/try-tuile.md](https://github.com/lapoule-dev/tuile/blob/main/docs/try-tuile.md).

## The engine is pinned

Every engine crate comes from `lapoule-dev/tuile` at one revision, written in
`Cargo.toml`. An engine change reaches the viewer only when someone moves it:

```bash
scripts/bump-engine.sh <40-character revision>
```

The sources (`lapoule-dev/tuile-sources`) and the film's crates
(`lapoule-dev/tuile-film`) are pinned in the same file, and each pins the
engine itself. All must name one engine revision:
`cargo metadata --locked --format-version 1 | scripts/check-one-engine.py`.

A nightly job (`engine drift`) tries the engine's `main` and goes red when the
next bump will need work. It commits nothing.

## Changing the engine and the viewer together

1. Clone both side by side.
2. In this clone, point cargo at your engine tree, without committing it:

   ```bash
   mkdir -p .cargo
   {
     echo '[patch."https://github.com/lapoule-dev/tuile"]'
     sed -n 's/^\(tuile-[a-z-]*\) = { git = "https:\/\/github.com\/lapoule-dev\/tuile".*/\1/p' Cargo.toml |
       while read -r crate; do echo "$crate = { path = \"../tuile/crates/$crate\" }"; done
   } >.cargo/config.toml
   ```

   `.cargo/` is ignored by git. Work and test as in one workspace. The
   lockfile changes while the patch is on: do not commit that change.
3. Push the engine branch and open its pull request. The engine's CI builds the
   viewer revision it pins against your change: if your change breaks the
   viewer, do step 4 before that pull request can be green.
4. Here, remove `.cargo/config.toml`, `scripts/bump-engine.sh <the engine
   branch's head>`, open the pull request and merge it.
5. In the engine pull request, move the `tuile-viewer` revision in
   `Cargo.toml` to the merged viewer commit. Merge it, with a merge commit.
6. Here, `scripts/bump-engine.sh <the engine's merge commit>`, so the pin is on
   `main` again. A rebase of the engine branch after step 4 orphans the pinned
   commit: bump again.

The support matrix (`docs/25-scene-support.md`) is the engine's file, and a
test here holds it to what the players do. To rewrite it, with the patch on:
`TUILE_SCENE_WRITE_SUPPORT=1 cargo test -p tuile-viewer --lib conformance`.

## The bench

Every push to `main` sends `repository_dispatch` `viewer-updated` to the
repository that flies the bench (`.github/workflows/bench-trigger.yml`), which
moves its pin of this repository and flies. It needs the secret
`BENCH_DISPATCH_TOKEN`, and fails without it.

## Releases

`.github/workflows/release-apps.yml` builds and signs the applications on a
`vX.Y.Z` tag equal to the workspace version. It needs the signing secrets it
names; without them it builds unsigned and attaches nothing.

## Licence

MIT OR Apache-2.0, at your option: `LICENSE-MIT`, `LICENSE-APACHE`, `NOTICE`.
