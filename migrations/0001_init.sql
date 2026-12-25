CREATE TABLE songs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  tune_name TEXT,
  composer TEXT,
  key_tonic_pc INTEGER NOT NULL CHECK (key_tonic_pc BETWEEN 0 AND 11),
  mode TEXT NOT NULL,
  default_bpm INTEGER NOT NULL CHECK (default_bpm BETWEEN 30 AND 240),
  is_strophic INTEGER NOT NULL DEFAULT 1 CHECK (is_strophic IN (0, 1)),
  has_lyrics INTEGER NOT NULL DEFAULT 1 CHECK (has_lyrics IN (0, 1)),
  lyrics_enabled INTEGER NOT NULL DEFAULT 1 CHECK (lyrics_enabled IN (0, 1)),
  verse_count INTEGER NOT NULL DEFAULT 0,
  phrase_count INTEGER NOT NULL DEFAULT 0,
  r2_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE service_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  service_date TEXT NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE service_set_songs (
  service_set_id INTEGER NOT NULL REFERENCES service_sets(id) ON DELETE CASCADE,
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  liturgical_role TEXT NOT NULL,
  PRIMARY KEY (service_set_id, song_id)
);

CREATE TABLE practice_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anon_client_id TEXT NOT NULL,
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('Soprano', 'Alto', 'Tenor', 'Bass')),
  mic_enabled INTEGER NOT NULL DEFAULT 0 CHECK (mic_enabled IN (0, 1)),
  accuracy_pct REAL,
  phrase_scores_json TEXT NOT NULL DEFAULT '[]',
  weakest_phrase_idx INTEGER,
  tempo_scale REAL NOT NULL DEFAULT 1.0,
  completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  client_run_id TEXT
);
CREATE UNIQUE INDEX idx_practice_runs_dedup
  ON practice_runs(anon_client_id, client_run_id) WHERE client_run_id IS NOT NULL;

-- Runs per voice for each service, counted as they come in.
CREATE TABLE service_pulse_cache (
  service_set_id INTEGER NOT NULL REFERENCES service_sets(id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('Soprano', 'Alto', 'Tenor', 'Bass')),
  practice_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (service_set_id, part)
);
