// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! Writes the sky's data into a directory, each file under the name a viewer
//! built on the same engine asks for ([`SkyAsset::file_name`]).
//!
//! ```text
//! cargo run -p tuile-sky-export -- <directory>
//! ```

use tuile_atmosphere::data::{Embedded, SkyAsset, SkyDataFetcher};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let directory = std::path::PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("usage: tuile-sky-export <directory>")?,
    );
    std::fs::create_dir_all(&directory)?;
    for asset in SkyAsset::ALL {
        let bytes = pollster::block_on(Embedded.fetch(asset))?;
        std::fs::write(directory.join(asset.file_name()), &bytes)?;
    }
    Ok(())
}
