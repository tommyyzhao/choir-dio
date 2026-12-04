-- Choir-Dio Cloudflare D1 initial schema (DESIGN.md §5)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS songs (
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

CREATE INDEX IF NOT EXISTS idx_songs_title ON songs(title);
CREATE INDEX IF NOT EXISTS idx_songs_tune_name ON songs(tune_name);

CREATE TABLE IF NOT EXISTS service_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  service_date TEXT NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_service_sets_current ON service_sets(is_current, service_date DESC);

CREATE TABLE IF NOT EXISTS service_set_songs (
  service_set_id INTEGER NOT NULL REFERENCES service_sets(id) ON DELETE CASCADE,
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  liturgical_role TEXT NOT NULL,
  PRIMARY KEY (service_set_id, song_id)
);

CREATE INDEX IF NOT EXISTS idx_service_set_songs_order ON service_set_songs(service_set_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE,
  google_sub TEXT UNIQUE,
  display_name TEXT,
  preferred_part TEXT CHECK (preferred_part IN ('Soprano', 'Alto', 'Tenor', 'Bass')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS email_otps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_email_otps_email_created ON email_otps(email, created_at DESC);

CREATE TABLE IF NOT EXISTS practice_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  anon_client_id TEXT NOT NULL,
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('Soprano', 'Alto', 'Tenor', 'Bass')),
  mic_enabled INTEGER NOT NULL DEFAULT 0 CHECK (mic_enabled IN (0, 1)),
  accuracy_pct REAL,
  phrase_scores_json TEXT NOT NULL DEFAULT '[]',
  weakest_phrase_idx INTEGER,
  tempo_scale REAL NOT NULL DEFAULT 1.0,
  completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_practice_runs_user_song_part
  ON practice_runs(user_id, song_id, part, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_practice_runs_anon_song_part
  ON practice_runs(anon_client_id, song_id, part, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_practice_runs_song_completed
  ON practice_runs(song_id, completed_at DESC);

CREATE TABLE IF NOT EXISTS service_pulse_cache (
  service_set_id INTEGER NOT NULL REFERENCES service_sets(id) ON DELETE CASCADE,
  part TEXT NOT NULL CHECK (part IN ('Soprano', 'Alto', 'Tenor', 'Bass')),
  practice_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (service_set_id, part)
);
