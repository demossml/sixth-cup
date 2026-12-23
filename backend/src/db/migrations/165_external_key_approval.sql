-- 165: per-key requirement that every write request has an owner-issued approval token.
ALTER TABLE external_api_keys ADD COLUMN require_approval_for_writes INTEGER NOT NULL DEFAULT 0;
