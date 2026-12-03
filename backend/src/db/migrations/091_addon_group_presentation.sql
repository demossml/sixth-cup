-- PWA product customizer: category presentation and selection behavior.
ALTER TABLE addon_groups ADD COLUMN selection_mode TEXT NOT NULL DEFAULT 'multiple';
ALTER TABLE addon_groups ADD COLUMN icon_key TEXT NOT NULL DEFAULT 'Coffee';

UPDATE addon_groups
   SET icon_key = CASE key
     WHEN 'sprinkle' THEN 'Sparkles'
     WHEN 'foam' THEN 'Milk'
     WHEN 'protein_milk' THEN 'Milk'
     WHEN 'butter' THEN 'Croissant'
     WHEN 'syrup' THEN 'CupSoda'
     WHEN 'sugar' THEN 'Sparkles'
     ELSE 'Coffee'
   END;
