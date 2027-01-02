// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! The GPU device lost under the application.
//!
//! A driver takes a device away — under memory or time pressure, on a reset,
//! on an unplugged adapter — and nothing else says so: `wgpu` goes on taking
//! commands, and in a browser drops them without a word, so a frame "drawn"
//! on a lost device is counted like any other over a black canvas. Every
//! surface, texture and buffer made from the device is gone with it, so the
//! application does not try to go on: from the moment it hears of the loss it
//! draws nothing, configures nothing — the surface keeps whatever it shows —
//! holds its loads, and says it. A new viewer is what draws again: a page's
//! package starts one itself.

use std::sync::{Arc, OnceLock};

use super::App;

/// Whether the device is lost, as its own callback says.
#[derive(Clone, Default)]
pub(crate) struct DeviceLoss {
    why: Arc<OnceLock<String>>,
}

impl DeviceLoss {
    /// Hears `device` be lost; `wake` asks for the turn of the loop that
    /// takes the news.
    pub(super) fn watch(device: &wgpu::Device, wake: impl Fn() + Send + 'static) -> Self {
        let loss = Self::default();
        let heard = loss.clone();
        // Every reason, `Destroyed` included: the application destroys no
        // device it goes on drawing with.
        device.set_device_lost_callback(move |reason, message| {
            heard.say(format!("{reason:?}: {message}"));
            wake();
        });
        loss
    }

    /// The first word is the one kept.
    pub(crate) fn say(&self, why: String) {
        let _ = self.why.set(why);
    }

    /// Why the device is lost, if it is.
    pub(super) fn why(&self) -> Option<&str> {
        self.why.get().map(String::as_str)
    }
}

impl App {
    /// Why the device is lost, once the application has taken the news.
    pub(crate) fn device_lost(&self) -> Option<&str> {
        self.active
            .as_ref()
            .filter(|active| active.loss_told)
            .and_then(|active| active.loss.why())
    }

    /// Whether the device is lost: asked before anything uses the GPU. The
    /// first time the answer is yes, it is also said.
    pub(super) fn the_device_is_lost(&mut self) -> bool {
        let Some(active) = self.active.as_mut() else {
            return false;
        };
        // A desktop's callback runs when the device is polled; a page's, on
        // its own.
        #[cfg(not(target_arch = "wasm32"))]
        let _ = active.gpu.device.poll(wgpu::PollType::Poll);
        let Some(why) = active.loss.why().map(str::to_owned) else {
            return false;
        };
        if !std::mem::replace(&mut active.loss_told, true) {
            self.say_the_device_is_lost(&why);
        }
        true
    }

    fn say_the_device_is_lost(&mut self, why: &str) {
        tracing::error!("the GPU device is lost, nothing more is drawn: {why}");
        metrics::counter!("tuile_gpu_device_lost_total").increment(1);
        self.note_on_the_tape("the GPU device is lost");
        // Nothing will wear what lands from here on.
        if let Some(session) = self.session.as_ref() {
            session.gate.shut();
        }
        // A page hears it as an event, and starts another viewer; anything
        // else tells the person, who has to.
        #[cfg(target_arch = "wasm32")]
        crate::desktop::device_lost(why);
        #[cfg(not(target_arch = "wasm32"))]
        self.messages.say(
            format!("{} stopped drawing", self.title),
            format!("The graphics device was lost. Open it again.\n\n{why}"),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A driver may say more than once: what it said first is what lost it.
    #[test]
    fn the_first_word_of_a_loss_is_kept() {
        let loss = DeviceLoss::default();
        assert_eq!(loss.why(), None);
        loss.say("the first".into());
        loss.say("the second".into());
        assert_eq!(loss.why(), Some("the first"));
    }
}
