// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The content formats this viewer reads.
//!
//! The engine's core reads none: a 3D Tiles source is given the codecs its
//! host wants, and one left out is a tile fetched and never drawn. Every
//! 3D Tiles source of the viewer, on a machine and in a page, takes these.

use tuile_core::content::Codecs;

/// glb, and the two legacy tile formats b3dm and pnts.
pub(crate) fn codecs() -> Codecs {
    Codecs::new()
        .with(tuile_gltf::GltfCodec::shared())
        .with(tuile_b3dm::codec::B3dmCodec::shared())
        .with(tuile_pnts::codec::PntsCodec::shared())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tuile_core::content::{ContentHints, DecodeContext};
    use tuile_core::texels::StoredPlan;

    /// A real textured glb: the glTF codec's own fixture, from the sources
    /// this build resolved.
    fn textured_glb() -> Vec<u8> {
        let at = crate::engine_source::package("tuile-gltf")
            .join("tests/fixtures/gltf-textures/png.glb");
        std::fs::read(&at).unwrap_or_else(|e| panic!("{}: {e}", at.display()))
    }

    /// A point tile of three points, as the legacy format writes one.
    fn pnts_tile() -> Vec<u8> {
        let body: Vec<u8> = [[0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]
            .into_iter()
            .flatten()
            .flat_map(f32::to_le_bytes)
            .collect();
        tuile_pnts::encode(
            r#"{"POINTS_LENGTH":3,"POSITION":{"byteOffset":0}}"#,
            &body,
            "{}",
            &[],
        )
    }

    /// **Every format the viewer registers decodes, and what comes out is
    /// drawable**: real payloads in, geometry and textures out.
    #[test]
    fn the_registry_the_viewer_wires_decodes_a_real_glb_and_the_legacy_tiles() {
        let codecs = codecs();
        let cx = DecodeContext::new(ContentHints {
            world_transform: glam::DMat4::IDENTITY,
            origin_ecef: glam::DVec3::ZERO,
            geometric_error: 0.0,
            stored: StoredPlan::OFF,
        });

        let glb = textured_glb();
        let content = codecs.decode_content(&glb, &cx).expect("the glb decodes");
        assert!(
            content.meshes.iter().any(|m| !m.positions.is_empty()),
            "a glb decodes to geometry"
        );
        assert!(!content.textures.is_empty(), "and to its texture");

        let b3dm = tuile_b3dm::encode(&glb, r#"{"BATCH_LENGTH":0}"#);
        let wrapped = codecs.decode_content(&b3dm, &cx).expect("the b3dm decodes");
        assert_eq!(wrapped.meshes.len(), content.meshes.len());

        let cloud = codecs
            .decode_content(&pnts_tile(), &cx)
            .expect("the pnts decodes");
        assert_eq!(cloud.points.len(), 1);
        assert_eq!(cloud.points[0].positions.len(), 3);
    }
}
