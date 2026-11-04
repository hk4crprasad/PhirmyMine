CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS nodes (
 id INT PRIMARY KEY, maintenance BOOLEAN NOT NULL DEFAULT TRUE, max_slots INT NOT NULL DEFAULT 1,
 memory_pool_mb INT NOT NULL DEFAULT 4608, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
INSERT IGNORE INTO nodes(id) VALUES (1);
CREATE TABLE IF NOT EXISTS users (
 id CHAR(36) PRIMARY KEY, google_sub VARCHAR(255) NOT NULL UNIQUE, email VARCHAR(254) NOT NULL UNIQUE,
 name VARCHAR(120) NOT NULL, role ENUM('user','admin') NOT NULL DEFAULT 'user', invited_at DATETIME(3),
 suspended BOOLEAN NOT NULL DEFAULT FALSE, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
);
CREATE TABLE IF NOT EXISTS oauth_flows (
 state_hash CHAR(64) PRIMARY KEY, verifier VARCHAR(128) NOT NULL, nonce VARCHAR(128) NOT NULL, expires_at DATETIME(3) NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash CHAR(64) PRIMARY KEY, user_id CHAR(36) NOT NULL, csrf VARCHAR(128) NOT NULL, expires_at DATETIME(3) NOT NULL,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS invitations (
 id CHAR(36) PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE, email VARCHAR(254) NOT NULL,
 expires_at DATETIME(3) NOT NULL, redeemed_at DATETIME(3), created_by CHAR(36) NOT NULL, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3)
);
CREATE TABLE IF NOT EXISTS servers (
 id CHAR(36) PRIMARY KEY, owner_id CHAR(36) NOT NULL, name VARCHAR(40) NOT NULL,
 state VARCHAR(32) NOT NULL DEFAULT 'requested', desired ENUM('offline','running') NOT NULL DEFAULT 'offline',
 engine_id INT UNIQUE, engine_uuid CHAR(36) UNIQUE, engine_identifier VARCHAR(16),
 java_port INT NOT NULL, bedrock_port INT NOT NULL, java_allocation INT, bedrock_allocation INT,
 memory_mb INT NOT NULL DEFAULT 2304, cpu INT NOT NULL DEFAULT 100, disk_mb INT NOT NULL DEFAULT 2048,
 reservation BOOLEAN NOT NULL DEFAULT FALSE, players INT, memory_bytes BIGINT NOT NULL DEFAULT 0,
 started_at DATETIME(3), empty_since DATETIME(3), stop_notice_at DATETIME(3), last_observed_at DATETIME(3),
 settings JSON NOT NULL DEFAULT '{}', last_error VARCHAR(200), created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), deleted_at DATETIME(3),
 active_java_port INT GENERATED ALWAYS AS (CASE WHEN deleted_at IS NULL THEN java_port ELSE NULL END) STORED UNIQUE,
 active_bedrock_port INT GENERATED ALWAYS AS (CASE WHEN deleted_at IS NULL THEN bedrock_port ELSE NULL END) STORED UNIQUE,
 active_owner VARCHAR(36) GENERATED ALWAYS AS (CASE WHEN deleted_at IS NULL THEN RTRIM(owner_id) ELSE NULL END) STORED UNIQUE,
 FOREIGN KEY(owner_id) REFERENCES users(id), INDEX(state), INDEX(reservation)
);
CREATE TABLE IF NOT EXISTS operations (
 id CHAR(36) PRIMARY KEY, server_id CHAR(36) NOT NULL, actor_id CHAR(36) NOT NULL,
 kind VARCHAR(20) NOT NULL, phase VARCHAR(40) NOT NULL DEFAULT 'new', status ENUM('pending','dispatched','done','failed') DEFAULT 'pending',
 idempotency_key VARCHAR(80) NOT NULL, payload JSON NOT NULL DEFAULT '{}', attempts INT NOT NULL DEFAULT 0,
 error VARCHAR(200), created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), dispatched_at DATETIME(3), finished_at DATETIME(3),
 UNIQUE(actor_id,idempotency_key), FOREIGN KEY(server_id) REFERENCES servers(id), INDEX(status,created_at)
);
CREATE TABLE IF NOT EXISTS queue_entries (
 server_id CHAR(36) PRIMARY KEY, operation_id CHAR(36) NOT NULL UNIQUE, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(server_id) REFERENCES servers(id), FOREIGN KEY(operation_id) REFERENCES operations(id), INDEX(created_at)
);
CREATE TABLE IF NOT EXISTS backups (
 id CHAR(36) PRIMARY KEY, server_id CHAR(36) NOT NULL, engine_uuid CHAR(36), status VARCHAR(20) DEFAULT 'pending',
 created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), FOREIGN KEY(server_id) REFERENCES servers(id)
);
CREATE TABLE IF NOT EXISTS audit_events (
 id BIGINT AUTO_INCREMENT PRIMARY KEY, actor_id CHAR(36), server_id CHAR(36), action VARCHAR(60) NOT NULL,
 details JSON NOT NULL DEFAULT '{}', created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), INDEX(created_at)
);
