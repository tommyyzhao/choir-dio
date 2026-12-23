//! What the browser remembers about one singer. The keys and shapes are those of earlier versions.
use crate::grade::Run;
use crate::json::Json;
use crate::player::{Mode, MODES};
use crate::score::*;
use crate::touch::Timbre;

const ID: &str = "choir_dio_anon_client_id";
const PART: &str = "choir_dio_preferred_part";
const BESTS: &str = "choir_dio_personal_bests";
const MASTERY: &str = "choir_dio_mastery_v1";
const PREFS: &str = "choir_dio_stage_prefs";
const HINT: &str = "choir_dio_bleed_hint_dismissed";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum View {
    Both,
    Sheet,
    Pitch,
}

pub const VIEWS: [View; 3] = [View::Both, View::Sheet, View::Pitch];

impl View {
    pub fn name(self) -> &'static str {
        ["split", "sheet", "pitch"][self as usize]
    }
}

pub struct Session {
    pub id: String,
    pub part: Part,
    pub hint_dismissed: bool,
    bests: Json,
    mastery: Json,
    prefs: Json,
    /// Keys and texts the host must store.
    pub writes: Vec<(&'static str, String)>,
}

fn key(slug: &str, part: Part) -> String {
    format!("{slug}::{}", part.name())
}

impl Session {
    pub fn new(read: impl Fn(&str) -> Option<String>, fresh_id: &str) -> Session {
        let object = |k: &str| {
            let v = read(k).and_then(|t| Json::parse(&t));
            v.filter(|v| matches!(v, Json::Obj(_))).unwrap_or(Json::Obj(vec![]))
        };
        let id = read(ID).filter(|id| !id.trim().is_empty());
        let mut writes = vec![];
        if id.is_none() {
            writes.push((ID, fresh_id.to_string()));
        }
        Session {
            id: id.unwrap_or_else(|| fresh_id.into()),
            part: read(PART).and_then(|p| Part::from_name(&p)).unwrap_or_default(),
            hint_dismissed: read(HINT).as_deref() == Some("1"),
            bests: object(BESTS),
            mastery: object(MASTERY),
            prefs: object(PREFS),
            writes,
        }
    }

    pub fn set_part(&mut self, part: Part) {
        self.part = part;
        self.writes.push((PART, part.name().into()));
    }

    pub fn dismiss_hint(&mut self) {
        self.hint_dismissed = true;
        self.writes.push((HINT, "1".into()));
    }

    pub fn best(&self, slug: &str, part: Part) -> Option<f64> {
        self.bests.get(&key(slug, part)).num()
    }

    /// Medal, 0 to 4.
    pub fn tier(&self, slug: &str, part: Part) -> i32 {
        self.mastery.get(&key(slug, part)).get("tier").int().unwrap_or(0)
    }

    /// Best result of a run that sang enough of the song.
    pub fn best_covered(&self, slug: &str, part: Part) -> f64 {
        self.mastery.get(&key(slug, part)).get("bestPct").num().unwrap_or(0.0)
    }

    /// Keeps a finished run. Returns the best before it.
    pub fn record(&mut self, slug: &str, part: Part, run: &Run, mode: Mode, tempo: f64, now: &str) -> Option<f64> {
        let key = key(slug, part);
        let before = self.bests.get(&key).num();
        if before.is_none_or(|b| run.accuracy > b) {
            self.bests.set(&key, run.accuracy);
            self.writes.push((BESTS, self.bests.text()));
        }
        let old = self.mastery.get(&key).clone();
        let num = |v: &Json| v.num().unwrap_or(0.0);
        let mut by_mode = old.get("bestByRung").clone();
        if !matches!(by_mode, Json::Obj(_)) {
            by_mode = Json::Obj(vec![]);
        }
        if run.covered && tempo >= 0.9 {
            let best = num(by_mode.get(mode.name())).max(run.accuracy);
            by_mode.set(mode.name(), best);
        }
        let best = if run.covered { run.accuracy } else { 0.0 };
        let record = obj! {
            "tier": num(old.get("tier")).max(run.tier as f64),
            "bestPct": num(old.get("bestPct")).max(best),
            "bestByRung": by_mode,
            "bestGoldPhrases": num(old.get("bestGoldPhrases")).max(run.golden.len() as f64),
            "runs": num(old.get("runs")) + 1.0,
            "lastSungAt": now,
        };
        self.mastery.set(&key, record);
        self.writes.push((MASTERY, self.mastery.text()));
        before
    }

    fn set(&mut self, name: &str, value: impl Into<Json>) {
        self.prefs.set(name, value);
        self.writes.push((PREFS, self.prefs.text()));
    }

    pub fn timbre(&self) -> Timbre {
        match self.prefs.get("timbre").str() {
            Some("organ" | "pad") => Timbre::Organ,
            _ => Timbre::Piano,
        }
    }
    pub fn set_timbre(&mut self, v: Timbre) {
        self.set("timbre", v.name());
    }
    pub fn view(&self) -> View {
        let name = self.prefs.get("viewMode").str().unwrap_or("");
        VIEWS.into_iter().find(|v| v.name() == name).unwrap_or(View::Both)
    }
    pub fn set_view(&mut self, v: View) {
        self.set("viewMode", v.name());
    }
    pub fn count_in(&self) -> bool {
        self.prefs.get("countInEnabled").bool().unwrap_or(true)
    }
    pub fn set_count_in(&mut self, v: bool) {
        self.set("countInEnabled", v);
    }
    /// The pitch view shows all voices instead of only the singer's range.
    pub fn wide(&self) -> bool {
        self.prefs.get("zoomMode").str() == Some("full-satb")
    }
    pub fn set_wide(&mut self, v: bool) {
        self.set("zoomMode", if v { "full-satb" } else { "my-part" });
    }
    pub fn mode(&self) -> Mode {
        let name = self.prefs.get("scaffoldMode").str().unwrap_or("");
        MODES.into_iter().find(|m| m.name() == name).unwrap_or(Mode::Lead)
    }
    pub fn set_mode(&mut self, v: Mode) {
        self.set("scaffoldMode", v.name());
    }
    pub fn tempo(&self, slug: &str) -> f64 {
        let v = self.prefs.get("tempoBySlug").get(slug).num();
        v.filter(|t| (0.0..=100.0).contains(t)).unwrap_or(1.0)
    }
    pub fn set_tempo(&mut self, slug: &str, tempo: f64) {
        let tempo = clamp_tempo(tempo);
        let mut all = self.prefs.get("tempoBySlug").clone();
        if !matches!(all, Json::Obj(_)) {
            all = Json::Obj(vec![]);
        }
        if (tempo - 1.0).abs() < 0.0005 {
            all.remove(slug);
        } else {
            all.set(slug, round_to(tempo, 10_000.0));
        }
        self.set("tempoBySlug", all);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_earlier_versions_stored() {
        let read = |k: &str| {
            let text = match k {
                PREFS => r#"{"timbre":"pad","tempoBySlug":{"a":0.8,"b":"x"},"viewMode":"sheet","other":[1]}"#,
                BESTS => r#"{"a::Alto":81.5}"#,
                PART => "Alto",
                ID => "me",
                _ => return None,
            };
            Some(text.to_string())
        };
        let mut s = Session::new(read, "new");
        assert!(s.writes.is_empty());
        assert_eq!((s.id.as_str(), s.part, s.timbre(), s.view()), ("me", Part::Alto, Timbre::Organ, View::Sheet));
        assert_eq!((s.tempo("a"), s.tempo("b"), s.tempo("c")), (0.8, 1.0, 1.0));
        assert_eq!((s.best("a", Part::Alto), s.best("a", Part::Bass)), (Some(81.5), None));
        s.set_tempo("a", 1.0);
        s.set_tempo("c", 1.23456);
        let want = r#"{"timbre":"pad","tempoBySlug":{"b":"x","c":1.2346},"viewMode":"sheet","other":[1]}"#;
        assert_eq!(s.writes.last().unwrap(), &(PREFS, want.to_string()));
        for broken in ["", "nope", "[1]"] {
            let s = Session::new(|_| Some(broken.into()), "new");
            assert_eq!((s.mode(), s.count_in(), s.tier("a", Part::Bass)), (Mode::Lead, true, 0));
        }
    }
}
