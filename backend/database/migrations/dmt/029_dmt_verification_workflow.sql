-- Keep historical blocked attempts immutable. Execution is a separate durable record.
CREATE TABLE dmt_verification_jobs (
  attempt_id BIGINT UNSIGNED NOT NULL,
  request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('QUEUED','SUBMITTED','VERIFIED','FAILED','UNKNOWN') NOT NULL,
  submission_deadline DATETIME(3) DEFAULT NULL,
  provider_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  evidence_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  outcome_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  PRIMARY KEY (attempt_id),
  UNIQUE KEY uq_dmt_verify_request (request_id),
  UNIQUE KEY uq_dmt_verify_proof (evidence_reference),
  KEY idx_dmt_verify_jobs (state, submission_deadline, attempt_id),
  CONSTRAINT fk_dmt_verify_job_attempt FOREIGN KEY (attempt_id) REFERENCES dmt_account_verification_attempts(id)
) ENGINE=InnoDB;

CREATE TABLE dmt_verification_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  attempt_id BIGINT UNSIGNED NOT NULL,
  state ENUM('QUEUED','SUBMITTED','VERIFIED','FAILED','UNKNOWN') NOT NULL,
  reason VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_dmt_verify_events (attempt_id, id),
  CONSTRAINT fk_dmt_verify_event_job FOREIGN KEY (attempt_id) REFERENCES dmt_verification_jobs(attempt_id)
) ENGINE=InnoDB;

-- Records fee intent only. These entries never move or reduce available wallet funds.
CREATE TABLE dmt_verification_fee_events (
  attempt_id BIGINT UNSIGNED NOT NULL,
  kind ENUM('RESERVATION_PLANNED','RESERVATION_VOIDED') NOT NULL,
  payer_id BIGINT UNSIGNED NOT NULL,
  quoted_charge_paise BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (attempt_id, kind),
  CONSTRAINT fk_dmt_verify_fee_job FOREIGN KEY (attempt_id) REFERENCES dmt_verification_jobs(attempt_id),
  CONSTRAINT fk_dmt_verify_fee_payer FOREIGN KEY (payer_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TRIGGER dmt_verification_events_no_update BEFORE UPDATE ON dmt_verification_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Verification events are append-only';
CREATE TRIGGER dmt_verification_events_no_delete BEFORE DELETE ON dmt_verification_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Verification events are append-only';
CREATE TRIGGER dmt_verification_fee_no_update BEFORE UPDATE ON dmt_verification_fee_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Verification fee events are append-only';
CREATE TRIGGER dmt_verification_fee_no_delete BEFORE DELETE ON dmt_verification_fee_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Verification fee events are append-only';
