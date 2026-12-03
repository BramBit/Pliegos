CREATE TABLE recommendation_invalidation (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  generation BIGINT NOT NULL DEFAULT 0,
  refresh_requested BIGINT NOT NULL DEFAULT 0,
  refresh_completed BIGINT NOT NULL DEFAULT 0,
  fanout_generation BIGINT,
  profile_cursor TEXT,
  CHECK (refresh_completed <= refresh_requested AND refresh_requested <= generation),
  CHECK ((fanout_generation IS NULL) = (profile_cursor IS NULL))
);

INSERT INTO recommendation_invalidation DEFAULT VALUES;

CREATE TABLE recommendation_pending_index (
  opportunity_id VARCHAR(255) PRIMARY KEY REFERENCES opportunities(id) ON DELETE CASCADE,
  generation BIGINT NOT NULL
);

CREATE INDEX recommendation_pending_index_generation
  ON recommendation_pending_index (generation, opportunity_id);
