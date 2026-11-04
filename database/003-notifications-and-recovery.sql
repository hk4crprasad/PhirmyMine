ALTER TABLE servers ADD COLUMN IF NOT EXISTS crash_count INT NOT NULL DEFAULT 0;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS crash_window_started DATETIME(3);
CREATE TABLE IF NOT EXISTS notifications (
 id CHAR(36) PRIMARY KEY, user_id CHAR(36) NOT NULL, kind VARCHAR(40) NOT NULL,
 dedupe_key VARCHAR(200) NOT NULL UNIQUE, payload JSON NOT NULL,
 status ENUM('pending','sent','failed') NOT NULL DEFAULT 'pending', attempts INT NOT NULL DEFAULT 0,
 next_attempt DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 FOREIGN KEY(user_id) REFERENCES users(id), INDEX(status,next_attempt)
);
