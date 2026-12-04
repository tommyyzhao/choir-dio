-- Choir-Dio migration 0003: FTS5 trigram search, covering indexes, and redundant index removal
PRAGMA foreign_keys = ON;

DROP INDEX IF EXISTS idx_users_email;
DROP INDEX IF EXISTS idx_users_google_sub;
DROP INDEX IF EXISTS idx_service_sets_current;
DROP INDEX IF EXISTS idx_email_otps_email_created;
DROP INDEX IF EXISTS idx_practice_runs_user_completed;
DROP INDEX IF EXISTS idx_service_set_songs_order;

CREATE INDEX IF NOT EXISTS idx_service_set_songs_order_cover
  ON service_set_songs(service_set_id, sort_order ASC, song_id, liturgical_role);

CREATE INDEX IF NOT EXISTS idx_practice_runs_user_completed_cover
  ON practice_runs(
    user_id,
    completed_at DESC,
    id DESC,
    song_id,
    part,
    mic_enabled,
    accuracy_pct,
    weakest_phrase_idx,
    tempo_scale
  );

CREATE VIRTUAL TABLE IF NOT EXISTS songs_fts USING fts5(
  slug,
  title,
  tune_name,
  composer,
  content='songs',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS songs_fts_ai AFTER INSERT ON songs BEGIN
  INSERT INTO songs_fts(rowid, slug, title, tune_name, composer)
  VALUES (new.id, new.slug, new.title, new.tune_name, new.composer);
END;

CREATE TRIGGER IF NOT EXISTS songs_fts_ad AFTER DELETE ON songs BEGIN
  INSERT INTO songs_fts(songs_fts, rowid, slug, title, tune_name, composer)
  VALUES ('delete', old.id, old.slug, old.title, old.tune_name, old.composer);
END;

CREATE TRIGGER IF NOT EXISTS songs_fts_au AFTER UPDATE ON songs BEGIN
  INSERT INTO songs_fts(songs_fts, rowid, slug, title, tune_name, composer)
  VALUES ('delete', old.id, old.slug, old.title, old.tune_name, old.composer);
  INSERT INTO songs_fts(rowid, slug, title, tune_name, composer)
  VALUES (new.id, new.slug, new.title, new.tune_name, new.composer);
END;

INSERT INTO songs_fts(songs_fts) VALUES('rebuild');
