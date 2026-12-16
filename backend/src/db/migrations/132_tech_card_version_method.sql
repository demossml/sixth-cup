-- 132: versioned cooking technology for tech cards.
ALTER TABLE tech_card_versions ADD COLUMN method_text TEXT;
UPDATE tech_card_versions
   SET method_text = (SELECT method_text FROM tech_cards WHERE tech_cards.id = tech_card_versions.card_id)
 WHERE method_text IS NULL;
