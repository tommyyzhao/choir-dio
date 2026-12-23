//! Lays a song out as sheet music.
#[cfg(feature = "oracle")]
pub fn oracle(_song: &crate::score::Score, _call: &crate::json::Json) -> crate::json::Json {
    crate::json::Json::Null
}
