//! Canvas drawing as a list of numbers. The host reads it in one pass, so a frame crosses into
//! JavaScript once instead of once per line.
/// Colours, fonts and words, sent to the host once and then named by number.
#[derive(Default)]
pub struct Words {
    known: Vec<String>,
    /// Finds a word by its hash: its number plus one, or 0 for a free place.
    places: Vec<u32>,
    /// Not yet with the host, in order of their numbers.
    pub fresh: Vec<String>,
}

impl Words {
    pub fn id(&mut self, word: &str) -> u32 {
        if self.known.len() * 2 >= self.places.len() {
            self.places = vec![0; (self.places.len() * 2).max(256)];
            for i in 0..self.known.len() {
                let at = self.place(&self.known[i]);
                self.places[at] = i as u32 + 1;
            }
        }
        let at = self.place(word);
        if self.places[at] == 0 {
            self.known.push(word.into());
            self.fresh.push(word.into());
            self.places[at] = self.known.len() as u32;
        }
        self.places[at] - 1
    }

    /// Where a word is, or would be.
    fn place(&self, word: &str) -> usize {
        let hash = word.bytes().fold(0x811c_9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x0100_0193));
        let mask = self.places.len() - 1;
        let mut at = hash as usize & mask;
        while self.places[at] != 0 && self.known[self.places[at] as usize - 1] != word {
            at = (at + 1) & mask;
        }
        at
    }
}

macro_rules! ops {
    ($($code:literal $name:ident($($arg:ident),*);)*) => {
        /// Same names and arguments as in the browser's 2D context.
        impl Pen<'_> {
            $(#[allow(clippy::too_many_arguments)]
            pub fn $name(&mut self, $($arg: f64),*) {
                self.out.push($code as f32);
                $(self.out.push($arg as f32);)*
            })*
        }
    };
}
macro_rules! word_ops {
    ($($code:literal $name:ident;)*) => {
        impl Pen<'_> {
            $(pub fn $name(&mut self, word: &str) {
                let id = self.words.id(word);
                self.out.extend([$code as f32, id as f32]);
            })*
        }
    };
}

/// Draws on one canvas.
pub struct Pen<'a> {
    pub words: &'a mut Words,
    pub out: &'a mut Vec<f32>,
}

ops! {
    1 save();
    2 restore();
    3 set_transform(a, b, c, d, e, f);
    4 clear_rect(x, y, w, h);
    5 fill_rect(x, y, w, h);
    6 stroke_rect(x, y, w, h);
    7 begin_path();
    8 close_path();
    9 move_to(x, y);
    10 line_to(x, y);
    11 quadratic_curve_to(cx, cy, x, y);
    12 arc(x, y, r, from, to);
    13 round_rect(x, y, w, h, r);
    14 fill();
    15 stroke();
    16 clip();
    17 rect(x, y, w, h);
    18 line_width(w);
    19 global_alpha(a);
    // Dash and gap; 0, 0 is a solid line.
    20 line_dash(dash, gap);
}
word_ops! {
    30 fill_style;
    31 stroke_style;
    32 font;
    33 text_align;
    34 text_baseline;
    35 line_cap;
    36 line_join;
}

impl Pen<'_> {
    pub fn fill_text(&mut self, text: &str, x: f64, y: f64) {
        let id = self.words.id(text);
        self.out.extend([40.0, id as f32, x as f32, y as f32]);
    }
    /// Squeezed if it would be wider than `max`.
    pub fn fill_text_within(&mut self, text: &str, x: f64, y: f64, max: f64) {
        let id = self.words.id(text);
        self.out.extend([41.0, id as f32, x as f32, y as f32, max as f32]);
    }
}

#[cfg(target_arch = "wasm32")]
mod host {
    #[link(wasm_import_module = "host")]
    extern "C" {
        pub fn measure(font: *const u8, font_len: usize, text: *const u8, text_len: usize) -> f64;
    }
}

/// Width of a text in CSS pixels.
#[cfg(target_arch = "wasm32")]
pub fn measure(font: &str, text: &str) -> f64 {
    unsafe { host::measure(font.as_ptr(), font.len(), text.as_ptr(), text.len()) }
}
#[cfg(not(target_arch = "wasm32"))]
pub fn measure(_font: &str, text: &str) -> f64 {
    text.chars().count() as f64 * 6.0
}
