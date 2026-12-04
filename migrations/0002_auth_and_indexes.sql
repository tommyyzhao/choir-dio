-- Choir-Dio migration 0002: OAuth PKCE state table, run claim deduplication, and composite covering indexes
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_to TEXT NOT NULL DEFAULT '/',
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expires_at ON oauth_states(expires_at);

ALTER TABLE practice_runs ADD COLUMN client_run_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_runs_dedup
  ON practice_runs(anon_client_id, client_run_id)
  WHERE client_run_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_practice_runs_user_completed
  ON practice_runs(user_id, completed_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_practice_runs_user_song_part_mic
  ON practice_runs(user_id, song_id, part, mic_enabled, accuracy_pct DESC);

CREATE INDEX IF NOT EXISTS idx_practice_runs_anon_song_part_mic
  ON practice_runs(anon_client_id, song_id, part, mic_enabled, accuracy_pct DESC);

CREATE INDEX IF NOT EXISTS idx_practice_runs_anon_unclaimed
  ON practice_runs(anon_client_id)
  WHERE user_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_service_sets_current_cover
  ON service_sets(is_current, service_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_email_otps_email_latest
  ON email_otps(email, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_service_set_songs_song_id
  ON service_set_songs(song_id, service_set_id);
