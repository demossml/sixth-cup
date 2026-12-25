-- 170: explicit migration marker for the categories -> Product group projection.
-- On fresh DBs this adds the local projection column. On deployments that already
-- received the column from an earlier runtime bootstrap, migrate.ts treats the
-- duplicate-column error as idempotent and records this migration as applied.
ALTER TABLE categories ADD COLUMN group_product_id INTEGER REFERENCES products(id);
