//! Just enough JSON: serde would add 57 KiB to the download, more than the rest of this crate.
use crate::small::{number, Decimal};
use std::fmt::Write;

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

pub const NULL: Json = Json::Null;

impl Json {
    pub fn parse(text: &str) -> Option<Json> {
        let mut p = Parser { s: text.as_bytes(), at: 0, depth: 0 };
        let v = p.value()?;
        p.space();
        (p.at == p.s.len()).then_some(v)
    }

    /// The field, or null.
    pub fn get(&self, key: &str) -> &Json {
        match self {
            Json::Obj(fields) => fields.iter().find(|f| f.0 == key).map_or(&NULL, |f| &f.1),
            _ => &NULL,
        }
    }

    pub fn set(&mut self, key: &str, value: impl Into<Json>) {
        let Json::Obj(fields) = self else { return };
        let value = value.into();
        match fields.iter_mut().find(|f| f.0 == key) {
            Some(f) => f.1 = value,
            None => fields.push((key.into(), value)),
        }
    }

    pub fn remove(&mut self, key: &str) {
        if let Json::Obj(fields) = self {
            fields.retain(|f| f.0 != key);
        }
    }

    pub fn num(&self) -> Option<f64> {
        match self {
            Json::Num(n) => Some(*n),
            _ => None,
        }
    }

    pub fn int(&self) -> Option<i32> {
        self.num().map(|n| n as i32)
    }

    pub fn bool(&self) -> Option<bool> {
        match self {
            Json::Bool(b) => Some(*b),
            _ => None,
        }
    }

    pub fn str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn string(&self) -> String {
        self.str().unwrap_or_default().into()
    }

    pub fn arr(&self) -> &[Json] {
        match self {
            Json::Arr(items) => items,
            _ => &[],
        }
    }

    pub fn fields(&self) -> &[(String, Json)] {
        match self {
            Json::Obj(fields) => fields,
            _ => &[],
        }
    }

    pub fn is_null(&self) -> bool {
        *self == Json::Null
    }

    pub fn write(&self, out: &mut String) {
        match self {
            Json::Null => out.push_str("null"),
            Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Json::Num(n) if n.is_finite() => _ = write!(out, "{}", Decimal(*n, 9, true)),
            Json::Num(_) => out.push_str("null"),
            Json::Str(s) => quote(s, out),
            Json::Arr(items) => {
                out.push('[');
                for (i, v) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    v.write(out);
                }
                out.push(']');
            }
            Json::Obj(fields) => {
                out.push('{');
                for (i, (k, v)) in fields.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    quote(k, out);
                    out.push(':');
                    v.write(out);
                }
                out.push('}');
            }
        }
    }

    pub fn text(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }
}

pub fn quote(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if c < ' ' => _ = write!(out, "\\u{:04x}", c as u32),
            c => out.push(c),
        }
    }
    out.push('"');
}

macro_rules! from {
    ($($t:ty: $v:ident => $e:expr),* $(,)?) => {$(
        impl From<$t> for Json { fn from($v: $t) -> Json { $e } }
    )*};
}
from! {
    f64: v => Json::Num(v),
    i32: v => Json::Num(v as f64),
    usize: v => Json::Num(v as f64),
    bool: v => Json::Bool(v),
    &str: v => Json::Str(v.into()),
    String: v => Json::Str(v),
}
impl<T: Into<Json>> From<Option<T>> for Json {
    fn from(v: Option<T>) -> Json {
        v.map_or(Json::Null, Into::into)
    }
}
impl<T: Into<Json>> From<Vec<T>> for Json {
    fn from(v: Vec<T>) -> Json {
        Json::Arr(v.into_iter().map(Into::into).collect())
    }
}

/// `obj! { "beat": 1.5, "part": "Alto" }`
#[macro_export]
macro_rules! obj {
    ($($k:tt : $v:expr),* $(,)?) => {
        $crate::json::Json::Obj(vec![$(($k.to_string(), $crate::json::Json::from($v))),*])
    };
}

struct Parser<'a> {
    s: &'a [u8],
    at: usize,
    depth: u32,
}

impl Parser<'_> {
    fn space(&mut self) {
        while self.s.get(self.at).is_some_and(|c| c.is_ascii_whitespace()) {
            self.at += 1;
        }
    }

    fn eat(&mut self, c: u8) -> bool {
        self.space();
        let hit = self.s.get(self.at) == Some(&c);
        self.at += hit as usize;
        hit
    }

    fn word(&mut self, word: &str, v: Json) -> Option<Json> {
        self.s[self.at..].starts_with(word.as_bytes()).then(|| {
            self.at += word.len();
            v
        })
    }

    fn value(&mut self) -> Option<Json> {
        self.space();
        match *self.s.get(self.at)? {
            b'n' => self.word("null", Json::Null),
            b't' => self.word("true", Json::Bool(true)),
            b'f' => self.word("false", Json::Bool(false)),
            b'"' => self.string().map(Json::Str),
            open @ (b'[' | b'{') => {
                self.at += 1;
                self.depth += 1;
                let v = if self.depth > 64 {
                    None
                } else if open == b'[' {
                    self.list(b']', |p| p.value()).map(Json::Arr)
                } else {
                    self.list(b'}', |p| {
                        p.space();
                        let key = p.string()?;
                        p.eat(b':').then(|| p.value())?.map(|v| (key, v))
                    })
                    .map(Json::Obj)
                };
                self.depth -= 1;
                v
            }
            _ => {
                let from = self.at;
                while self.s.get(self.at).is_some_and(|c| b"+-.eE0123456789".contains(c)) {
                    self.at += 1;
                }
                std::str::from_utf8(&self.s[from..self.at]).ok().and_then(number).map(Json::Num)
            }
        }
    }

    fn list<T>(&mut self, close: u8, item: fn(&mut Self) -> Option<T>) -> Option<Vec<T>> {
        let mut out = vec![];
        if self.eat(close) {
            return Some(out);
        }
        loop {
            out.push(item(self)?);
            if self.eat(close) {
                return Some(out);
            }
            if !self.eat(b',') {
                return None;
            }
        }
    }

    fn hex(&mut self) -> Option<u32> {
        let h = std::str::from_utf8(self.s.get(self.at..self.at + 4)?).ok()?;
        self.at += 4;
        u32::from_str_radix(h, 16).ok()
    }

    fn string(&mut self) -> Option<String> {
        if self.s.get(self.at) != Some(&b'"') {
            return None;
        }
        self.at += 1;
        let mut out = vec![];
        loop {
            let c = *self.s.get(self.at)?;
            self.at += 1;
            match c {
                b'"' => return String::from_utf8(out).ok(),
                b'\\' => {
                    let e = *self.s.get(self.at)?;
                    self.at += 1;
                    let c = match e {
                        b'n' => '\n',
                        b't' => '\t',
                        b'r' => '\r',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'u' => {
                            let mut u = self.hex()?;
                            if (0xd800..0xdc00).contains(&u) && self.s[self.at..].starts_with(b"\\u") {
                                self.at += 2;
                                u = 0x10000 + ((u - 0xd800) << 10) + self.hex()?.wrapping_sub(0xdc00);
                            }
                            char::from_u32(u).unwrap_or('\u{fffd}')
                        }
                        c => c as char,
                    };
                    out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                }
                c => out.push(c),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        let text = r#"{"a":[1,-0.5,2500000],"b":{"c":null,"d":true},"e":"é \"x\" \\ \n ♪"}"#;
        let v = Json::parse(text).unwrap();
        assert_eq!(v.text(), text);
        assert_eq!(v.get("a").arr()[1].num(), Some(-0.5));
        assert_eq!(Json::parse(r#""\ud83c\udfb5\u00e9""#).unwrap().str(), Some("🎵é"));
        for bad in ["", "{", "[1,]", "{\"a\"}", "1 2", "\"\\ud800", "nul", &"[".repeat(99)] {
            assert_eq!(Json::parse(bad), None, "{bad}");
        }
    }
}
