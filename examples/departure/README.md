<!-- SPDX-License-Identifier: MIT OR Apache-2.0 -->
<!-- Copyright (c) lapoule.dev -->

# departure — the cut, on the globe, with a hand on the camera

The viewer over a relief served **cut**, on the glide the seam census fails on. One
command, no catalog, no token, no network.

```sh
cargo run --release -p tuile-departure
```

The window opens at 7 500 m over the Alps looking south, on the census's own first
pose. Then pick **View ▸ Diagnostic View: Departure** from the menu bar — or press
**`D`** until the menu-bar readout says `VIEW: Departure`, which cycles the ten views.

(`tuile://view?diagnostic=departure` asks for it by name, but only of the **bundled**
application: a binary started by `cargo run` is not what the system hands a `tuile://`
URL to.)

The ground is then shaded by **how far the surface actually drawn stands from the
ground its own mesh states**, signed, with a legend in metres at the foot of the
window.

| colour | what it is |
|---|---|
| grey | a surface on the ground its mesh states, to within what f32 resolves there (about three metres) |
| blue → white | a facet hanging **under** it — what a flat facet does on a curved body, and what takes a band of sky out from under the limb |
| yellow → red | a facet standing **over** it: the stitch sliding an edge vertex onto a neighbour's line, and saddles |

A decade of metres is one step of the ramp, because the quantity runs from a few metres
inside a tile of a valley to tens of kilometres inside a root's facets, and no ramp in
metres reads at both ends.

**What it does not show.** A cut's departure from the body has two halves. This view
shows the **sag** — the half that takes ground away. The other half, the **bulge** of a
facet laid as a supporting plane standing *over* the body, would have to be measured
against the body rather than against the mesh, and the mesh does not carry how far its
own vertices were lifted off it: that is a per-vertex quantity the wire format has no
room for yet. The bulge is held by the baker's own test
(`crates/tuile-terrain/tests/cut_on_the_globe.rs`), which bounds it at every level.

## What to look at

- **The limb, from 7 km up.** That is where the census counts its open pixels: coarse
  ground is drawn there as a stand-in for ground a hundred times finer, and it is the
  one place a few kilometres of departure become a hole in the globe.
- **Descend.** The departure fades as finer tiles land. **Climb**, and it comes back.
  The cut's tolerance is the tile's own error and the tile is the camera's, so this is
  the eye choosing the bound — watched rather than argued.
- **The Relief menu.** *Off — the source's full grid* turns the cut off: the ground goes
  grey everywhere, which is what the view reads over a mesh at the grid's own
  resolution. The looser rungs (twice, four times the tile's error) widen the facets
  and the departure with them.

## Why this host and not the public viewer

The cut (`tuile_simplify`) runs where a reader holds a grid of heights and builds the
mesh itself. The public viewer's globe is a quantized-mesh service: its meshes arrive
cut by somebody else, at levels where a street is a tile and the body's curvature
inside one facet is millimetres. Nothing of what the cut costs on a curved body is
visible there.

This host serves the census's own ground instead — an alpine massif in a box twelve
degrees on a side, the ellipsoid everywhere else, from the root down — so every coarse
tile is a cut of the globe itself. Same relief, same declared sampling, same cut as
`crates/tuile-wgpu/tests/seam_census.rs`.

## The flags

Every `tuile-viewer` flag works, and what is typed wins over the pose above:

```sh
cargo run --release -p tuile-departure -- --lon 6.865 --lat 45.935 --altitude 800 --pitch 8
```
