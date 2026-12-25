//! The rules for songs. `run` takes a song as JSON and leaves a report as JSON in memory.
mod model;
mod validate;

use std::cell::RefCell;

thread_local!(static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) });

/// Room for a song of `len` bytes.
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|b| {
        *b = vec![0; len];
        b.as_mut_ptr()
    })
}

/// Checks the reserved song. Returns the report's length, negative when it is why the song cannot be read.
#[no_mangle]
pub extern "C" fn run() -> i32 {
    BUFFER.with_borrow_mut(|b| {
        let result = serde_json::from_slice(b).and_then(|song| serde_json::to_vec(&validate::validate(&song)));
        let ok = result.is_ok();
        *b = result.unwrap_or_else(|e| e.to_string().into_bytes());
        if ok { b.len() as i32 } else { -(b.len() as i32) }
    })
}

#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    BUFFER.with_borrow(|b| b.as_ptr())
}
