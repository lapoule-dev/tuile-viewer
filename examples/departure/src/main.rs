// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The viewer over a relief served **cut**, on the glide the census fails
//! on — for looking at the departure view with a hand on the camera.
//!
//! ```text
//! cargo run --release -p tuile-departure
//! ```
//!
//! Then pick **View > Diagnostic View: Departure** from the menu bar, or
//! press `D` until the readout says so, and read the ground against the
//! legend at the foot of the window.
//!
//! # Why this exists and the public viewer will not do
//!
//! The cut (`tuile_simplify`) runs where a reader holds a grid of
//! heights and builds the mesh itself. The public viewer's globe is a
//! quantized-mesh service: its meshes arrive cut by somebody else, at
//! levels where a street is a tile and the body's curvature inside one
//! facet is millimetres. Nothing of what the cut costs on a curved body is
//! visible there.
//!
//! This host serves the census's own ground instead: an alpine massif in a
//! box twelve degrees on a side, the ellipsoid everywhere else
//! ([`Outside::Ellipsoid`]), from the root down — so every coarse tile is
//! a cut of the globe itself, which is where a facet departs from the body
//! by kilometres. It is the same relief, the same sampling and the same
//! cut as `tuile-wgpu/tests/seam_census.rs`, and the window opens on that
//! test's first pose.
//!
//! # What to look for
//!
//! - **Grey ground** is a surface on the ground its mesh states.
//! - **Blue** is a facet hanging under it — what a chord does on a curved
//!   body, and what takes a band of sky out from under the limb.
//! - **Red** is a facet standing over it — what a supporting plane does,
//!   and what swallows a low camera.
//! - **Descend**, and the departure fades as finer tiles land; **climb**,
//!   and it comes back. The cut's tolerance is the tile's own error and
//!   the tile is the camera's: that is the eye choosing the bound, watched
//!   rather than argued.
//! - **Look at the limb** from 7 km up, where the census counted its open
//!   pixels. Coarse ground is drawn there as a stand-in for ground a
//!   hundred times finer, and it is the one place a few kilometres of
//!   departure become a hole in the globe.

use std::sync::Arc;

use bytes::Bytes;
use tuile_core::fetch::Fetched;
use tuile_core::raster::{ImageryCoord, ImageryProvider, RasterError, TilingScheme};
use tuile_terrain::{
    GeoRect, HeightfieldSource, Heights, LayerJson, Outside, TerrainSource, TerrainSourceError,
    TileSteps,
};
use tuile_viewer::{Identity, ImageryChoice, Sources, TerrainChoice, ViewerHost};

/// The summit the relief stands on, and how far it reaches from it in
/// degrees — fading to the ellipsoid over the outer half, so the box's
/// edge is not a cliff. The census's own figures.
const SUMMIT: (f64, f64) = (6.865, 45.833);
const REACH: f64 = 6.0;

/// The step the relief is declared to be sampled at, metres. **This is
/// what makes a tile be cut at all**: a source that declares no sampling
/// is read at the grid it declares and laid whole, and then there is no
/// departure to look at.
const SAMPLE_SPACING_M: f64 = 0.5;

/// The deepest level served.
const MAX_LEVEL: u32 = 16;

/// An alpine massif: a summit 4.7 km up, ridges a couple of kilometres
/// apart and half a kilometre high, and smaller ones on them.
struct Alps;

impl Heights for Alps {
    fn height(&self, lon: f64, lat: f64) -> f64 {
        let (dl, dp) = (lon - SUMMIT.0, lat - SUMMIT.1);
        let fade = |d: f64| {
            let t = ((REACH - d.abs()) / (REACH / 2.0)).clamp(0.0, 1.0);
            t * t * (3.0 - 2.0 * t)
        };
        let (e, n) = (dl * 77_600.0, dp * 111_150.0);
        let massif = 3_400.0 * (-(e * e + n * n) / (2.0 * 7_000.0 * 7_000.0)).exp();
        let ridges = 450.0 * (e / 1_100.0).sin() * (n / 1_500.0).cos()
            + 160.0 * (e / 260.0 + 1.0).sin() * (n / 330.0).sin();
        (1_300.0 + massif + ridges) * fade(dl) * fade(dp)
    }

    fn footprint(&self) -> GeoRect {
        GeoRect::from_degrees(
            SUMMIT.0 - REACH,
            SUMMIT.1 - REACH,
            SUMMIT.0 + REACH,
            SUMMIT.1 + REACH,
        )
    }
}

/// The relief, cut, as a terrain source serves it.
fn relief() -> HeightfieldSource<Alps> {
    HeightfieldSource {
        // Declared sampling: the reader asks for a grid the halving can
        // close and cuts it to each tile's own error.
        tile_steps: TileSteps::new(76, Vec::new(), Some(SAMPLE_SPACING_M))
            .expect("a sampling declaration"),
        // The ellipsoid outside the box, so the globe is whole and the
        // coarse levels — the ones that depart from the body by
        // kilometres — exist to be looked at.
        outside: Outside::Ellipsoid,
        ..HeightfieldSource::new(Alps, MAX_LEVEL)
    }
}

struct Relief(HeightfieldSource<Alps>);

#[async_trait::async_trait]
impl TerrainSource for Relief {
    async fn fetch_tile(
        &self,
        coord: tuile_terrain::TileCoord,
    ) -> Result<Fetched<Vec<u8>>, TerrainSourceError> {
        self.0.tile(coord).map(Fetched::undated)
    }
}

/// One picture for every tile: a coarse check, so the real picture places
/// the eye without standing in for the measurement.
struct Check(Bytes);

#[async_trait::async_trait]
impl ImageryProvider for Check {
    fn tiling_scheme(&self) -> TilingScheme {
        TilingScheme::geographic()
    }
    async fn fetch_tile_bytes(&self, _: ImageryCoord) -> Result<Fetched<Bytes>, RasterError> {
        Ok(Fetched::undated(self.0.clone()))
    }
}

fn check() -> Bytes {
    const SIDE: u32 = 256;
    const CELL: u32 = 32;
    let picture = image::RgbImage::from_fn(SIDE, SIDE, |x, y| {
        let dark = ((x / CELL) + (y / CELL)).is_multiple_of(2);
        if dark {
            image::Rgb([112, 116, 104])
        } else {
            image::Rgb([138, 142, 128])
        }
    });
    let mut bytes = Vec::new();
    {
        use image::ImageEncoder;
        image::codecs::png::PngEncoder::new(&mut bytes)
            .write_image(picture.as_raw(), SIDE, SIDE, image::ExtendedColorType::Rgb8)
            .expect("a picture this host drew itself");
    }
    bytes.into()
}

struct Departure;

#[async_trait::async_trait]
impl ViewerHost for Departure {
    fn identity(&self) -> Identity {
        Identity {
            executable: "tuile-departure".into(),
            // Its own store, so a look at cut ground never files tiles
            // among the public viewer's.
            store: "departure".into(),
            ..Identity::default()
        }
    }

    fn terrain(&self) -> TerrainChoice {
        TerrainChoice {
            asset: 1,
            cache: "departure-relief".into(),
        }
    }

    fn imagery(&self) -> Vec<ImageryChoice> {
        vec![ImageryChoice::new("check", "Check", 1, "synthetic")]
    }

    async fn connect(&self) -> Result<Arc<dyn Sources>, String> {
        Ok(Arc::new(Departure))
    }
}

#[async_trait::async_trait]
impl Sources for Departure {
    async fn terrain(&self, _: i64) -> Result<(LayerJson, Arc<dyn TerrainSource>), String> {
        let source = relief();
        Ok((source.layer(), Arc::new(Relief(source))))
    }

    async fn imagery(&self, _: i64) -> Result<Arc<dyn ImageryProvider>, String> {
        Ok(Arc::new(Check(check())))
    }
}

/// The census's first pose, as the flags spell it: `pitch` counts degrees
/// below the horizon here, where the test counts them the other way round.
const START: [&str; 10] = [
    "--lon",
    "6.86",
    "--lat",
    "46.13",
    "--altitude",
    "7500",
    "--heading",
    "180",
    "--pitch",
    "15",
];

fn main() -> ! {
    // The window opens on the census's pose, so one command shows the case
    // that was failing. What a person types comes after and wins, so the
    // same binary takes any other view: the defaults are a command line
    // like any other and not a second set of knobs.
    let mut arguments: Vec<String> = START.iter().map(|f| (*f).to_owned()).collect();
    arguments.extend(std::env::args().skip(1));
    tuile_viewer::main_with(Departure, arguments)
}
