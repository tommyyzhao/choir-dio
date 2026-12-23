//! Choir Dio's page: a state machine that takes events and leaves orders for a small JavaScript host.
#[macro_use]
pub mod json;
pub mod grade;
#[cfg(feature = "oracle")]
pub mod oracle;
pub mod player;
pub mod score;
pub mod session;
pub mod timeline;
pub mod touch;
pub mod voice;
