-- 142: fix legacy voucher expiry backfill from UTC end-of-day to Europe/Moscow local end-of-day.
UPDATE vouchers
   SET expires_at = (expires_day + 1) * 86400000 - 3 * 3600 * 1000
 WHERE expires_at = (expires_day + 1) * 86400000;
