ALTER TABLE servers ALTER COLUMN memory_mb SET DEFAULT 3584;
ALTER TABLE nodes ALTER COLUMN memory_pool_mb SET DEFAULT 7168;
START TRANSACTION;
UPDATE nodes SET memory_pool_mb=GREATEST(memory_pool_mb,7168) WHERE id=1;
UPDATE servers SET memory_mb=3584 WHERE deleted_at IS NULL AND memory_mb=2304;
COMMIT;
