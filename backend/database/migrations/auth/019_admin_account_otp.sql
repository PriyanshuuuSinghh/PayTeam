CREATE TABLE admin_account_otp_challenges (
  user_id BIGINT UNSIGNED NOT NULL,
  purpose ENUM('profile', 'password') NOT NULL,
  challenge_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  change_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  destination_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  otp_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  token_version_snapshot INT UNSIGNED NOT NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  resend_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at DATETIME(3) NOT NULL,
  attempted_at DATETIME(3) NOT NULL,
  accepted_at DATETIME(3) DEFAULT NULL,
  consumed_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (user_id, purpose),
  CONSTRAINT fk_admin_account_otp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
