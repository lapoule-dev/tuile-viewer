// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The legend beside the departure view (`app::DIAGNOSTICS`, `departure`):
//! what the colours on the ground are worth, in metres.
//!
//! The view shades the ground by how far the surface drawn stands from the
//! ground its own mesh states — the flat facet against the curve its
//! vertices sit on — and that quantity runs from centimetres inside a tile
//! of a street to kilometres inside a root's facets. So the ramp is a
//! decade of metres a step, and without the figures beside it a colour
//! means nothing: blue is not "low", it is "this far under the ground the
//! source stated, and the picture is missing that much of the globe".
//!
//! Two columns of swatches, under and over. Under is what a cut facet
//! almost always does — a flat facet passes below the curve through its
//! own corners — and it is the half that opens a hole at the limb. Over is
//! the stitch, where an edge vertex is slid onto a neighbour's line, and
//! saddles; it is listed because a reading has to be placeable, not
//! because it is common. The colours are
//! [`tuile_wgpu::departure_colour`], the same function the shader paints
//! the ground with, so a swatch and the ground beside it cannot disagree.

use tuile_wgpu::{departure_colour, departure_legend, DEPARTURE_FLOOR_M, DEPARTURE_ON_IT};

/// The legend's em at density one, the room around its text and between a
/// swatch and the text it labels.
const TEXT_SIZE: f64 = 11.0;
const PAD: f64 = 6.0;
const GAP: f64 = 5.0;
/// A swatch, square, at density one.
const SWATCH: f64 = 12.0;
/// The panel behind it, linear: the same dark the tiles' labels wear, so
/// the two read as one instrument.
const BACKGROUND: [f32; 4] = [0.0, 0.0, 0.0, 0.78];
const TEXT: [f32; 4] = [1.0, 1.0, 1.0, 1.0];

/// The legend, laid out for a view of `size` device pixels at density
/// `scale`, its bottom-left corner `above` pixels up from the foot of the
/// view — clear of the credits bar.
///
/// Returns the panel and the swatches as one mesh and the text as labels,
/// both already in device pixels, for the overlay to draw as it draws the
/// tiles' labels.
pub(super) fn legend(
    size: (u32, u32),
    scale: f64,
    above: f64,
) -> (Vec<tuile_ui::Vertex>, Vec<tuile_ui::Label>) {
    let font = tuile_ui::Font::bundled();
    let density = scale.max(1.0);
    let em = (TEXT_SIZE * density) as f32;
    let (pad, gap, swatch) = (PAD * density, GAP * density, SWATCH * density);
    let line = f64::from(font.line_height(em)).max(swatch);

    // Coarsest first, as the ramp is read: every decade, then the floor,
    // then the ground the facet sits on.
    let mut rows: Vec<(Option<f32>, String)> = departure_legend()
        .into_iter()
        .map(|metres| (Some(metres), metres_text(metres)))
        .collect();
    rows.push((None, format!("under {}", metres_text(DEPARTURE_FLOOR_M))));

    let masks: Vec<tuile_ui::Mask> = rows
        .iter()
        .map(|(_, text)| font.rasterize(text, em))
        .collect();
    let widest = masks
        .iter()
        .map(|m| f64::from(m.width))
        .fold(0.0_f64, f64::max);
    let width = pad + swatch + gap + swatch + gap + widest + pad;
    let height = pad + line * rows.len() as f64 + pad;
    let left = pad;
    let top = (f64::from(size.1) - above - height).max(0.0);

    let mut mesh = Vec::new();
    quad(
        &mut mesh,
        (left, top, left + width, top + height),
        BACKGROUND,
    );
    let mut labels = Vec::new();
    for (row, ((metres, _), mask)) in rows.iter().zip(&masks).enumerate() {
        let y = top + pad + line * row as f64;
        let mid = y + (line - swatch) / 2.0;
        // Under, then over — and on the floor row, one swatch of the
        // colour a facet on the ground wears, spanning both columns.
        match metres {
            Some(metres) => {
                for (column, signed) in [-metres, *metres].into_iter().enumerate() {
                    let x = left + pad + (swatch + gap) * column as f64;
                    quad(
                        &mut mesh,
                        (x, mid, x + swatch, mid + swatch),
                        opaque(departure_colour(signed)),
                    );
                }
            }
            None => {
                let x = left + pad;
                quad(
                    &mut mesh,
                    (x, mid, x + swatch * 2.0 + gap, mid + swatch),
                    opaque(DEPARTURE_ON_IT),
                );
            }
        }
        let text_x = left + pad + swatch + gap + swatch + gap;
        let text_y = y + (line - f64::from(mask.height)) / 2.0;
        labels.push(tuile_ui::Label {
            mask: mask.clone(),
            position: [text_x as f32, text_y as f32],
            color: TEXT,
        });
    }
    (mesh, labels)
}

/// A figure with its unit, as a legend writes it: metres under a
/// kilometre, centimetres under a metre.
fn metres_text(metres: f32) -> String {
    if metres >= 1000.0 {
        format!("{:.0} km", metres / 1000.0)
    } else if metres >= 1.0 {
        format!("{metres:.0} m")
    } else {
        format!("{:.0} cm", metres * 100.0)
    }
}

fn opaque(c: [f32; 3]) -> [f32; 4] {
    [c[0], c[1], c[2], 1.0]
}

/// Two triangles over the rectangle `(left, top, right, bottom)`.
fn quad(mesh: &mut Vec<tuile_ui::Vertex>, r: (f64, f64, f64, f64), colour: [f32; 4]) {
    for (x, y) in [
        (r.0, r.1),
        (r.2, r.1),
        (r.0, r.3),
        (r.0, r.3),
        (r.2, r.1),
        (r.2, r.3),
    ] {
        mesh.push(tuile_ui::Vertex::new(x, y, colour));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// **The legend names every step of the ramp the shader shades by**,
    /// and a swatch for each sign of each step plus one for ground on the
    /// body: otherwise a colour on the globe is a colour and not a figure.
    #[test]
    fn the_legend_has_a_row_for_every_step_of_the_ramp() {
        let steps = departure_legend().len();
        let (mesh, labels) = legend((512, 256), 1.0, 20.0);
        assert_eq!(labels.len(), steps + 1);
        // The panel, two swatches a step, and one for the floor row.
        assert_eq!(mesh.len(), 6 * (1 + 2 * steps + 1));
        // Read coarsest first, in kilometres down to centimetres.
        assert_eq!(metres_text(5000.0), "5 km");
        assert_eq!(metres_text(5.0), "5 m");
        assert_eq!(metres_text(0.05), "5 cm");
    }

    /// **It stays inside the view**, however small: a legend hanging off
    /// the top of a short window is a legend nobody reads.
    #[test]
    fn the_legend_is_laid_inside_the_view() {
        for size in [(320u32, 200u32), (512, 256), (3840, 2160)] {
            for scale in [1.0, 2.0] {
                let (mesh, labels) = legend(size, scale, 20.0);
                for v in &mesh {
                    assert!(v.position[1] >= 0.0, "{size:?} at {scale}: {v:?}");
                }
                for l in &labels {
                    assert!(l.position[0] >= 0.0 && l.position[1] >= 0.0, "{size:?}");
                }
            }
        }
    }
}
