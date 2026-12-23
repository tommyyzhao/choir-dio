//! Choir Dio's page: a state machine that takes events and leaves orders for a small JavaScript host.
#[macro_use]
pub mod json;
pub mod engrave;
pub mod grade;
#[cfg(feature = "oracle")]
pub mod oracle;
pub mod paint;
pub mod player;
pub mod roll;
pub mod score;
pub mod session;
pub mod theme;
pub mod timeline;
pub mod touch;
pub mod voice;
