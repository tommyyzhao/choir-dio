-- Choir-Dio migration 0004: Covering index for automatic service_date Sunday rollover
PRAGMA foreign_keys = ON;

CREATE INDEX IF NOT EXISTS idx_service_sets_date_cover
  ON service_sets(service_date ASC, is_current DESC, id DESC);
