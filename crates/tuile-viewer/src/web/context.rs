// SPDX-License-Identifier: MIT OR Apache-2.0
// Copyright (c) lapoule.dev

//! A browser's WebGL context lost: the canvas raises `webglcontextlost`, and
//! the device drawing through it hears nothing. A WebGPU canvas never raises
//! it.

use wasm_bindgen::closure::Closure;
use wasm_bindgen::{JsCast, JsValue};
use winit::platform::web::WindowExtWebSys;
use winit::window::Window;

use crate::app::DeviceLoss;

/// Says `loss` if the context of `window`'s canvas is lost.
pub(crate) fn watch(window: &Window, loss: &DeviceLoss) {
    let Some(canvas) = window.canvas() else {
        return;
    };
    let heard = loss.clone();
    let lost = Closure::once_into_js(move || {
        heard.say("the canvas's WebGL context is lost".to_owned());
        super::page::poke();
    });
    // Once: a canvas raises it again only for a context restored, which this
    // viewer never draws into.
    let options = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&options, &"once".into(), &JsValue::TRUE);
    if let Err(e) = canvas.add_event_listener_with_callback_and_add_event_listener_options(
        "webglcontextlost",
        lost.unchecked_ref(),
        options.unchecked_ref(),
    ) {
        tracing::warn!("a lost WebGL context will go unsaid: {e:?}");
    }
}
