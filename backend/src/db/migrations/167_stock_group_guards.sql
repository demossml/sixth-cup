-- 167: stock group integrity guards. Groups are existing Evotor product groups (products.is_group=1).
CREATE TRIGGER IF NOT EXISTS trg_stock_items_group_insert
BEFORE INSERT ON stock_items
WHEN NEW.group_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'stock_group_invalid')
  WHERE NOT EXISTS (SELECT 1 FROM products WHERE id = NEW.group_id AND is_group = 1);
END;
CREATE TRIGGER IF NOT EXISTS trg_stock_items_group_update
BEFORE UPDATE OF group_id ON stock_items
WHEN NEW.group_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'stock_group_invalid')
  WHERE NOT EXISTS (SELECT 1 FROM products WHERE id = NEW.group_id AND is_group = 1);
END;
CREATE TRIGGER IF NOT EXISTS trg_stock_group_delete_guard
BEFORE DELETE ON products
WHEN OLD.is_group = 1
BEGIN
  SELECT RAISE(ABORT, 'stock_group_in_use')
  WHERE EXISTS (SELECT 1 FROM stock_items WHERE group_id = OLD.id)
     OR EXISTS (SELECT 1 FROM products WHERE parent_product_id = OLD.id);
END;
