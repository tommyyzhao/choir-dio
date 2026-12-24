-- Nobody signs in any more: drop the login tables (all empty) and the column that pointed at them.
CREATE TABLE practice_runs_new (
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

INSERT INTO practice_runs_new (
  id, anon_client_id, song_id, part, mic_enabled, accuracy_pct,
  phrase_scores_json, weakest_phrase_idx, tempo_scale, completed_at, client_run_id
)
SELECT
  id, anon_client_id, song_id, part, mic_enabled, accuracy_pct,
  phrase_scores_json, weakest_phrase_idx, tempo_scale, completed_at, client_run_id
FROM practice_runs;

DROP TABLE practice_runs;
ALTER TABLE practice_runs_new RENAME TO practice_runs;

CREATE UNIQUE INDEX idx_practice_runs_dedup
  ON practice_runs(anon_client_id, client_run_id)
  WHERE client_run_id IS NOT NULL;
CREATE INDEX idx_practice_runs_anon_song_part_mic
  ON practice_runs(anon_client_id, song_id, part, mic_enabled, accuracy_pct DESC);
CREATE INDEX idx_practice_runs_song_completed
  ON practice_runs(song_id, completed_at DESC);

DROP TABLE sessions;
DROP TABLE email_otps;
DROP TABLE oauth_states;
DROP TABLE users;

-- A set that never got a song.
DELETE FROM service_sets
WHERE slug = 'choral-classics'
  AND NOT EXISTS (SELECT 1 FROM service_set_songs WHERE service_set_id = service_sets.id);
