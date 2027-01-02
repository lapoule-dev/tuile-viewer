// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The files of the repositories this build takes crates from, for the tests
//! that hold the viewer to them: the scene language's schema and examples, the
//! support matrix, the other players' sources, and a codec's fixtures.
//!
//! They are read from those sources AS THIS BUILD RESOLVED THEM: the
//! checkout cargo made of the pinned revision, or the working tree a local
//! `[patch]` names. Asked of cargo when a test runs, never embedded by a
//! relative path.

// Compiled for tests alone: a missing file is a test failing.
#![allow(clippy::panic)]

use std::path::PathBuf;
use std::sync::OnceLock;

fn metadata() -> &'static serde_json::Value {
    static METADATA: OnceLock<serde_json::Value> = OnceLock::new();
    METADATA.get_or_init(|| {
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
        serde_json::from_slice(&out.stdout).expect("its JSON")
    })
}

/// The directory of `package`, whichever repository the build takes it from.
pub(crate) fn package(package: &str) -> PathBuf {
    metadata()["packages"]
        .as_array()
        .expect("packages")
        .iter()
        .find(|p| p["name"] == package)
        .and_then(|p| p["manifest_path"].as_str())
        .and_then(|manifest| std::path::Path::new(manifest).parent())
        .unwrap_or_else(|| panic!("{package} is a dependency"))
        .to_path_buf()
}

/// Where a file of the engine's repository is.
pub(crate) fn path(file: &str) -> PathBuf {
    // <root>/crates/tuile-core
    package("tuile-core").join("../..").join(file)
}

/// A file of the engine's repository.
pub(crate) fn read(file: &str) -> String {
    read_at(path(file))
}

/// A file of the film's repository.
pub(crate) fn film(file: &str) -> String {
    // <root>/crates/tuile-film-native
    read_at(package("tuile-film-native").join("../..").join(file))
}

fn read_at(at: PathBuf) -> String {
    std::fs::read_to_string(&at).unwrap_or_else(|e| panic!("{}: {e}", at.display()))
}
