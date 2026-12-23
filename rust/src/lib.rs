//! Choir Dio's rules in Rust. `run` takes one JSON call and leaves one JSON answer in memory.
pub mod model;
pub mod recap;
pub mod validate;

use model::*;
use serde::Deserialize;
use std::cell::RefCell;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Call {
    Validate(Score),
    Summarize(Score, Option<String>, i64),
    Cents(f64, i64),
    Recap(Run, Vec<Phrase>, Option<f64>),
    Pulse(String, String, Vec<PartCount>),
    Search(Vec<SongSummary>, String),
}

pub fn answer(input: &[u8]) -> serde_json::Result<Vec<u8>> {
    match serde_json::from_slice(input)? {
        Call::Validate(score) => serde_json::to_vec(&validate::validate(&score)),
        Call::Summarize(score, key, version) => serde_json::to_vec(&validate::summarize(score, key, version)),
        Call::Cents(hz, midi) => serde_json::to_vec(&recap::cents(hz, midi)),
        Call::Recap(run, phrases, best) => serde_json::to_vec(&recap::recap(run, &phrases, best)),
        Call::Pulse(slug, label, counts) => serde_json::to_vec(&recap::pulse(slug, label, &counts)),
        Call::Search(songs, query) => serde_json::to_vec(&recap::search(songs, &query)),
    }
}

thread_local!(static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) });

/// Room for a call of `len` bytes.
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|b| {
        *b = vec![0; len];
        b.as_mut_ptr()
    })
}

/// Answers the reserved call. Returns the answer's length, negative when it is an error message.
#[no_mangle]
pub extern "C" fn run() -> i32 {
    BUFFER.with_borrow_mut(|b| {
        let result = answer(b);
        let ok = result.is_ok();
        *b = result.unwrap_or_else(|e| e.to_string().into_bytes());
        if ok { b.len() as i32 } else { -(b.len() as i32) }
    })
}

#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    BUFFER.with_borrow(|b| b.as_ptr())
}
