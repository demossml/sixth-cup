-- 160: A/B experiment definitions and stable per-user assignments.
CREATE TABLE IF NOT EXISTS experiments (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  variants_json TEXT NOT NULL DEFAULT '["control","variant"]',
  active INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS experiment_assignments (
  experiment_key TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  variant TEXT NOT NULL,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (experiment_key, user_id)
);
CREATE INDEX IF NOT EXISTS idx_experiment_assignments_key ON experiment_assignments(experiment_key, variant);
