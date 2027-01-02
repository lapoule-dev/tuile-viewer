// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The sky's data in a page: the air tables, the star table and the Moon's
//! surface, which a wasm build does not hold and the page's server serves.
//!
//! Nothing waits for them. The globe is drawn at once — without the tables
//! there is no air over it, without the star table no star, without the Moon's
//! surface a smooth disc — and what arrives is drawn from the next frame.

use std::time::Duration;

use tuile_atmosphere::data::SkyDataError;
use tuile_core::fetch::FetchError;

/// The longest wait between two askings of a file that did not arrive.
const LONGEST_WAIT: Duration = Duration::from_secs(60);

/// How long before a file that did not arrive is asked for again, after
/// `failed` failures in a row: doubling from a second. `None` when asking
/// again cannot help — the server has no such file, or serves another content
/// under its name.
fn again_after(error: &SkyDataError, failed: u32) -> Option<Duration> {
    match error {
        SkyDataError::Content { .. }
        | SkyDataError::Fetch(FetchError::NotFound(_) | FetchError::UnsupportedScheme { .. }) => {
            None
        }
        SkyDataError::Fetch(_) => {
            let doubled = Duration::from_secs(1 << failed.saturating_sub(1).min(16));
            Some(doubled.min(LONGEST_WAIT))
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub(crate) use page::{data, retrieve};

#[cfg(target_arch = "wasm32")]
mod page {
    use std::cell::{Cell, RefCell};
    use std::sync::Arc;

    use tuile_atmosphere::data::{load, Served, SkyAsset, SkyData};

    thread_local! {
        /// One store a page: a viewer started in the place of another, after
        /// a lost device, draws with what has arrived.
        static HELD: SkyData = SkyData::empty();
        /// The assets a task is asking for.
        static ASKED: RefCell<[bool; 3]> = const { RefCell::new([false; 3]) };
    }

    /// What has arrived.
    pub(crate) fn data() -> SkyData {
        HELD.with(Clone::clone)
    }

    /// Asks `directory`, an absolute URL, for what is not held yet.
    pub(crate) fn retrieve(directory: Option<&str>) {
        let Some(directory) = directory else {
            tracing::warn!("no `sky` directory: no air, no star, a smooth Moon");
            return;
        };
        let directory = match url::Url::parse(directory) {
            Ok(url) => url,
            Err(e) => {
                tracing::error!("`sky` is not a URL, no sky data: {e}");
                return;
            }
        };
        let served = Arc::new(Served::new(directory, Arc::new(tuile_web::WebFetcher)));
        let data = data();
        for (i, asset) in SkyAsset::ALL.into_iter().enumerate() {
            let asked = ASKED.with(|a| std::mem::replace(&mut a.borrow_mut()[i], true));
            if asked || data.holds(asset) {
                continue;
            }
            let (served, data) = (Arc::clone(&served), data.clone());
            let failed = Cell::new(0);
            wasm_bindgen_futures::spawn_local(async move {
                loop {
                    let Err(error) = load(served.as_ref(), &data, asset).await else {
                        // A still view is drawn again with it.
                        crate::web::page::poke();
                        break;
                    };
                    failed.set(failed.get() + 1);
                    let Some(wait) = super::again_after(&error, failed.get()) else {
                        tracing::error!("the sky's data is not there: {error}");
                        break;
                    };
                    tracing::warn!("the sky's data has not arrived, asked again: {error}");
                    sleep(wait).await;
                }
                ASKED.with(|a| a.borrow_mut()[i] = false);
            });
        }
    }

    /// `wait`, on the page's own timer.
    async fn sleep(wait: std::time::Duration) {
        let millis = i32::try_from(wait.as_millis()).unwrap_or(i32::MAX);
        let elapsed = js_sys::Promise::new(&mut |done, _| {
            let armed = web_sys::window().map(|window| {
                window.set_timeout_with_callback_and_timeout_and_arguments_0(&done, millis)
            });
            if !matches!(armed, Some(Ok(_))) {
                tracing::warn!("no timer in this page: asked again at once");
                let _ = done.call0(&wasm_bindgen::JsValue::NULL);
            }
        });
        let _ = wasm_bindgen_futures::JsFuture::from(elapsed).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tuile_atmosphere::data::SkyAsset;

    fn url() -> url::Url {
        url::Url::parse("https://host.test/sky/stars").expect("url")
    }

    /// A file the server does not have, or another content under its name, is
    /// not asked for again; a network that failed is, less and less often.
    #[test]
    fn a_failed_network_is_asked_again_and_a_wrong_server_is_not() {
        let gone = SkyDataError::Fetch(FetchError::NotFound(url()));
        assert_eq!(again_after(&gone, 1), None);
        let other = SkyDataError::Content {
            asset: SkyAsset::Stars,
            message: String::new(),
        };
        assert_eq!(again_after(&other, 1), None);

        let down = SkyDataError::Fetch(FetchError::Io {
            url: url(),
            message: String::new(),
        });
        assert_eq!(again_after(&down, 1), Some(Duration::from_secs(1)));
        assert_eq!(again_after(&down, 3), Some(Duration::from_secs(4)));
        assert_eq!(again_after(&down, 40), Some(LONGEST_WAIT));
    }
}
