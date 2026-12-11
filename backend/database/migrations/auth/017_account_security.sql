-- Legacy reset links have no destination or version evidence.
ALTER TABLE auth_password_reset_tokens
  ADD COLUMN recovery_channel ENUM('email', 'mobile') DEFAULT NULL,
  ADD COLUMN destination_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN token_version_snapshot INT UNSIGNED DEFAULT NULL,
  ADD CONSTRAINT chk_reset_destination_binding CHECK (
    (recovery_channel IS NULL AND destination_hash IS NULL AND token_version_snapshot IS NULL)
    OR
    (recovery_channel IS NOT NULL AND destination_hash IS NOT NULL AND token_version_snapshot IS NOT NULL)
  );

UPDATE auth_password_reset_tokens SET used_at = UTC_TIMESTAMP() WHERE used_at IS NULL;

CREATE TABLE account_security_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  target_user_id BIGINT UNSIGNED NOT NULL,
  event_type ENUM('contacts_changed', 'admin_password_reset') NOT NULL,
  outcome ENUM('succeeded') NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_account_security_target (target_user_id, created_at),
  CONSTRAINT fk_account_security_actor FOREIGN KEY (actor_user_id) REFERENCES users(id),
  CONSTRAINT fk_account_security_target FOREIGN KEY (target_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER account_security_events_no_update BEFORE UPDATE ON account_security_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account security events are append-only';

CREATE TRIGGER account_security_events_no_delete BEFORE DELETE ON account_security_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account security events are append-only';
