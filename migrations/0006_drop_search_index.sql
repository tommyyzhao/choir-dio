-- The page searches by itself, and a hundred songs need no indexes. For databases older than 0001 as it is now.
DROP TRIGGER IF EXISTS songs_fts_ai;
DROP TRIGGER IF EXISTS songs_fts_ad;
DROP TRIGGER IF EXISTS songs_fts_au;
DROP TABLE IF EXISTS songs_fts;
DROP INDEX IF EXISTS idx_songs_title;
DROP INDEX IF EXISTS idx_songs_tune_name;
DROP INDEX IF EXISTS idx_service_sets_current_cover;
DROP INDEX IF EXISTS idx_service_sets_date_cover;
DROP INDEX IF EXISTS idx_service_set_songs_order_cover;
DROP INDEX IF EXISTS idx_service_set_songs_song_id;
DROP INDEX IF EXISTS idx_practice_runs_anon_song_part_mic;
DROP INDEX IF EXISTS idx_practice_runs_song_completed;
