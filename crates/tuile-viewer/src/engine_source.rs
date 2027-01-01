// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The engine's own files, for the tests that hold the viewer to them: the
//! scene language's schema and examples, the support matrix, and the other
//! players' sources.
//!
//! They are read from the engine's sources AS THIS BUILD RESOLVED THEM: the
//! checkout cargo made of the pinned revision, or the working tree a local
//! `[patch]` names. Asked of cargo when a test runs, never embedded by a
//! relative path.

// Compiled for tests alone: a missing file is a test failing.
#![allow(clippy::panic)]

use std::path::PathBuf;
use std::sync::OnceLock;

/// The root of the engine's repository.
fn root() -> &'static PathBuf {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        let out = std::process::Command::new(env!("CARGO"))
            .args(["metadata", "--format-version", "1"])
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .output()
            .expect("cargo metadata runs");
        assert!(
            out.status.success(),
            "cargo metadata: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let metadata: serde_json::Value = serde_json::from_slice(&out.stdout).expect("its JSON");
        let manifest = metadata["packages"]
            .as_array()
            .expect("packages")
            .iter()
            .find(|p| p["name"] == "tuile-core")
            .and_then(|p| p["manifest_path"].as_str())
            .expect("tuile-core is a dependency");
        // <root>/crates/tuile-core/Cargo.toml
        std::path::Path::new(manifest)
            .ancestors()
            .nth(3)
            .expect("the engine's root")
            .to_path_buf()
    })
}

/// Where a file of the engine's repository is.
pub(crate) fn path(file: &str) -> PathBuf {
    root().join(file)
}

/// A file of the engine's repository.
pub(crate) fn read(file: &str) -> String {
    let at = path(file);
    std::fs::read_to_string(&at).unwrap_or_else(|e| panic!("{}: {e}", at.display()))
}
