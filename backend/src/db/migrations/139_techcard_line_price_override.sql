-- 139: per-line manual price override + explicit zero/missing cost visibility.
ALTER TABLE tech_card_lines ADD COLUMN price_mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE tech_card_lines ADD COLUMN manual_unit_cost_kop INTEGER;
