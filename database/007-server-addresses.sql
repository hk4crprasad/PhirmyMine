CREATE TABLE IF NOT EXISTS server_addresses (
 slug VARCHAR(32) PRIMARY KEY, server_id CHAR(36) NOT NULL,
 desired VARCHAR(12) NOT NULL DEFAULT 'present', state VARCHAR(16) NOT NULL DEFAULT 'pending',
 error VARCHAR(180), attempts INT NOT NULL DEFAULT 0,
 next_attempt_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), verified_at DATETIME(3),
 created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE, INDEX(server_id), INDEX(next_attempt_at)
);
INSERT IGNORE INTO server_addresses(slug,server_id)
 SELECT CONCAT('world-',LEFT(id,8)),id FROM servers WHERE deleted_at IS NULL;
