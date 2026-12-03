-- Молочные добавки — в схему молока.
--
-- Исторически молоко завели как добавки (`modifiers.group_key='milk'`), поэтому в справочнике
-- «Добавки» висели строки, которые каталог всё равно игнорирует (молоко — отдельная схема).
-- Переносим их вариантами в существующие схемы молока и убираем из справочника добавок.
-- Новые схемы молока не создаём и товарам схемы не назначаем: молоко появляется там,
-- где владелец его уже настроил.

INSERT INTO milk_scheme_variants(scheme_id, product_id, label, is_default, is_free, send_to_receipt, sort_order, active)
SELECT s.id, m.linked_product_id, m.name, 0, 0, 1, 10 + m.sort_order, 1
  FROM milk_schemes s
  JOIN modifiers m
    ON lower(m.group_key) = 'milk'
   AND m.linked_product_id IS NOT NULL
 WHERE s.active = 1
   AND NOT EXISTS (
         SELECT 1 FROM milk_scheme_variants v
          WHERE v.scheme_id = s.id AND v.product_id = m.linked_product_id);

-- Молоко больше не опция схемы добавок.
DELETE FROM modifier_scheme_options
 WHERE modifier_id IN (SELECT id FROM modifiers WHERE lower(group_key) = 'milk');
DELETE FROM modifier_scheme_items
 WHERE modifier_id IN (SELECT id FROM modifiers WHERE lower(group_key) = 'milk');
DELETE FROM modifiers WHERE lower(group_key) = 'milk';
