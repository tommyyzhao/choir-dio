//! Choir Dio's page: a state machine that takes events and leaves orders for a small JavaScript host.
#[macro_use]
pub mod json;
pub mod app;
pub mod dial;
pub mod engrave;
pub mod grade;
pub mod html;
pub mod icons;
#[cfg(feature = "oracle")]
pub mod oracle;
pub mod page;
pub mod paint;
pub mod player;
pub mod roll;
pub mod score;
pub mod session;
pub mod sheet;
pub mod small;
pub mod theme;
pub mod timeline;
pub mod touch;
pub mod voice;

/// What the host (`src/web/host.ts`) calls. Texts come in through one buffer.
#[cfg(target_arch = "wasm32")]
mod door {
    use crate::app::{App, Now};
    use crate::json::Json;
    use crate::voice::Reading;
    use std::cell::RefCell;

    #[link(wasm_import_module = "host")]
    extern "C" {
        /// The page as HTML.
        fn page(at: *const u8, len: usize);
        /// A list of orders as JSON, each a list that starts with its name.
        fn orders(at: *const u8, len: usize);
        /// The next colour, font or text that `paint` names by number.
        fn word(at: *const u8, len: usize);
        /// Repaints a canvas: 0 the stage, 1 the score, 2 what was sung.
        fn paint(layer: u32, at: *const f32, len: usize);
    }

    #[derive(Default)]
    struct Door {
        app: Option<App>,
        now: Now,
        text: Vec<u8>,
        page: String,
    }
    thread_local!(static DOOR: RefCell<Door> = RefCell::default());

    fn with<T: Default>(act: impl FnOnce(&mut App) -> T) -> T {
        DOOR.with_borrow_mut(|d| {
            let Some(app) = &mut d.app else { return T::default() };
            app.now = d.now;
            let answer = act(app);
            hand_over(app, &mut d.page);
            answer
        })
    }

    /// Gives the host all that changed.
    fn hand_over(app: &mut App, shown: &mut String) {
        // The page first: orders may be about what is new on it.
        if app.dirty {
            let html = app.draw();
            if html != *shown {
                unsafe { page(html.as_ptr(), html.len()) };
                *shown = html;
            }
        }
        if app.orders.pop().is_some() {
            app.orders.push(']');
            app.orders.insert(0, '[');
            unsafe { orders(app.orders.as_ptr(), app.orders.len()) };
            app.orders.clear();
        }
        for w in app.words.fresh.drain(..) {
            unsafe { word(w.as_ptr(), w.len()) };
        }
        let roll = &mut app.roll;
        for (i, list) in [&mut roll.stage, &mut roll.strip, &mut roll.ink].into_iter().enumerate() {
            if !list.is_empty() {
                unsafe { paint(i as u32, list.as_ptr(), list.len()) };
                list.clear();
            }
        }
    }

    fn texts(first: usize) -> (String, String) {
        DOOR.with_borrow_mut(|d| {
            let rest = d.text.split_off(first.min(d.text.len()));
            let read = |b| String::from_utf8(b).unwrap_or_default();
            (read(std::mem::take(&mut d.text)), read(rest))
        })
    }

    /// Where the host writes the texts of the next call.
    #[no_mangle]
    extern "C" fn room(len: usize) -> *mut u8 {
        DOOR.with_borrow_mut(|d| {
            d.text = vec![0; len];
            d.text.as_mut_ptr()
        })
    }

    #[no_mangle]
    extern "C" fn now(ms: f64, audio: f64, latency: f64, knows_latency: bool, hearing: bool) {
        DOOR.with_borrow_mut(|d| d.now = Now { ms, audio, latency, knows_latency, hearing });
    }

    #[no_mangle]
    extern "C" fn start(first: usize) {
        let about = Json::parse(&texts(first).0).unwrap_or(Json::Null);
        DOOR.with_borrow_mut(|d| d.app = Some(App::new(&about)));
        with(|app| app.start(about.get("path").str().unwrap_or("/")));
    }

    /// The first text is the event as JSON, the second an answer of the server.
    #[no_mangle]
    extern "C" fn event(first: usize) -> bool {
        let (e, body) = texts(first);
        let e = Json::parse(&e).unwrap_or(Json::Null);
        with(|app| app.event(&e, &body))
    }

    #[no_mangle]
    extern "C" fn pump() {
        with(App::pump);
    }

    #[no_mangle]
    extern "C" fn frame() -> f64 {
        with(App::frame)
    }

    /// A reading of the microphone; `hz` is 0 and `echo` -1 when unknown.
    #[no_mangle]
    extern "C" fn hear(hz: f64, confidence: f64, rms: f64, echo: f64, at: f64, captured: f64) {
        let known = |v: f64, from: f64| (v >= from).then_some(v);
        let r = Reading { hz: known(hz, 1.0), confidence, rms, echo: known(echo, 0.0), at };
        with(|app| app.hear(r, captured));
    }
}
