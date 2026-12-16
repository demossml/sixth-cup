-- 137: DeepSeek cache usage columns + simple assistant memory store.
ALTER TABLE ai_turns ADD COLUMN cache_hit_tokens INTEGER;
ALTER TABLE ai_turns ADD COLUMN cache_miss_tokens INTEGER;
CREATE TABLE IF NOT EXISTS ai_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT,
  owner_id TEXT,
  kind TEXT NOT NULL DEFAULT 'note',
  content TEXT NOT NULL,
  source TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_memories_store ON ai_memories(store_uuid, created_at);
