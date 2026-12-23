//! Pieces of HTML.
use crate::small::Decimal;
use std::fmt::{Display, Formatter, Result, Write};

/// Text from outside, safe between tags and inside quotes.
pub struct Esc<'a>(pub &'a str);

impl Display for Esc<'_> {
    fn fmt(&self, f: &mut Formatter) -> Result {
        for c in self.0.chars() {
            match c {
                '&' => f.write_str("&amp;")?,
                '<' => f.write_str("&lt;")?,
                '"' => f.write_str("&quot;")?,
                c => f.write_char(c)?,
            }
        }
        Ok(())
    }
}

/// A length in hundredths, which is finer than any screen shows.
pub struct N(pub f64);

impl Display for N {
    fn fmt(&self, f: &mut Formatter) -> Result {
        Decimal(self.0, 2, true).fmt(f)
    }
}

/// `text` when `on`, else nothing.
pub fn when(on: bool, text: &str) -> &str {
    if on { text } else { "" }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_safe_text() {
        assert_eq!(Esc("<a href=\"x\">&").to_string(), "&lt;a href=&quot;x&quot;>&amp;");
    }
}
