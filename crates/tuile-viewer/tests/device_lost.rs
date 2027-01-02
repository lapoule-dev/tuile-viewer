// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The GPU device lost under the application: it says so, and reports no
//! picture from then on.
//!
//! The loss is forced (`Device::destroy`), so nothing loads the GPU to get it.
//! A machine without a usable adapter skips, with a printed reason, unless
//! `TUILE_REQUIRE_GPU` is set.

use crate::host_passes::{light_at_rest, viewer};

/// Turns taken over a lost device, the view moved before each: far more than
/// a moved view takes to be drawn.
const TURNS: u32 = 60;

#[test]
fn a_lost_device_is_said_and_nothing_more_is_drawn() {
    std::thread::Builder::new()
        .stack_size(8 * 1024 * 1024)
        .spawn(|| {
            let store = tempfile::tempdir().expect("a directory");
            let Some(mut viewer) = viewer(store.path(), false) else {
                return;
            };
            light_at_rest(&mut viewer);
            assert_eq!(viewer.device_lost(), None, "lost before anything lost it");

            viewer.lose_the_device();
            let mut drawn = 0;
            for _ in 0..TURNS {
                viewer.pan((0.02, 0.0));
                drawn += u32::from(viewer.turn().is_some());
                std::thread::sleep(viewer.wake());
            }

            assert_eq!(drawn, 0, "pictures reported drawn on a lost device");
            assert!(viewer.device_lost().is_some(), "the loss is not said");
        })
        .expect("a thread")
        .join()
        .expect("the test");
}
