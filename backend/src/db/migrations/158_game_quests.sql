-- 158: daily game quests progress (cosmetic/achievement layer, no cashback).
CREATE TABLE IF NOT EXISTS game_quest_progress (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  quest_code TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  PRIMARY KEY (user_id, day, quest_code)
);
