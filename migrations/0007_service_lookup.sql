-- The library looks up services for each song. The primary key starts with service_set_id.
CREATE INDEX idx_service_set_songs_song_id ON service_set_songs(song_id, service_set_id);
CREATE INDEX idx_service_sets_date ON service_sets(service_date, id DESC);
