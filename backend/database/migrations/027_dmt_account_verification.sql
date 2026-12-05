CREATE TABLE dmt_payout_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payer_id BIGINT UNSIGNED NOT NULL,
  number_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_dmt_recipient_payer (id, payer_id),
  UNIQUE KEY uq_dmt_recipient_number (payer_id, number_fingerprint),
  CONSTRAINT fk_dmt_recipient_payer FOREIGN KEY (payer_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE payout_beneficiaries
  ADD COLUMN recipient_id BIGINT UNSIGNED DEFAULT NULL,
  ADD UNIQUE KEY uq_dmt_destination_recipient (id, user_id, recipient_id),
  ADD KEY idx_dmt_recipient_destinations (recipient_id, user_id),
  ADD CONSTRAINT fk_dmt_destination_recipient FOREIGN KEY (recipient_id, user_id) REFERENCES dmt_payout_recipients(id, payer_id),
  ADD COLUMN bank_ifsc_code CHAR(11) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN bank_account_ciphertext VARBINARY(64) DEFAULT NULL,
  ADD CONSTRAINT chk_payout_local_bank_destination CHECK (
    (gateway = 'PAYTEAM_LOCAL_BANK' AND recipient_id IS NOT NULL AND bank_ifsc_code IS NOT NULL AND bank_account_ciphertext IS NOT NULL)
    OR (gateway <> 'PAYTEAM_LOCAL_BANK' AND bank_ifsc_code IS NULL AND bank_account_ciphertext IS NULL)
  );

CREATE TRIGGER payout_beneficiaries_guard_destination BEFORE UPDATE ON payout_beneficiaries FOR EACH ROW
BEGIN
  IF OLD.recipient_id IS NOT NULL AND NOT (NEW.recipient_id <=> OLD.recipient_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A different payout recipient requires a new destination';
  END IF;
  IF OLD.gateway = 'PAYTEAM_LOCAL_BANK' AND
    (NEW.gateway <> OLD.gateway OR NEW.user_id <> OLD.user_id
      OR NEW.provider_beneficiary_reference <> OLD.provider_beneficiary_reference
      OR NOT (NEW.bank_ifsc_code <=> OLD.bank_ifsc_code)
      OR NOT (NEW.bank_account_ciphertext <=> OLD.bank_account_ciphertext)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A different local bank destination requires a new beneficiary';
  END IF;
  IF NEW.gateway <> OLD.gateway OR NEW.provider_beneficiary_reference <> OLD.provider_beneficiary_reference
    OR NEW.user_id <> OLD.user_id OR NOT (NEW.recipient_id <=> OLD.recipient_id) THEN
    SET NEW.verification_status = 'NOT_VERIFIED';
  END IF;
END;

CREATE TABLE dmt_destination_verification_evidence (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  beneficiary_id BIGINT UNSIGNED NOT NULL,
  payer_id BIGINT UNSIGNED NOT NULL,
  recipient_id BIGINT UNSIGNED NOT NULL,
  destination_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  evidence_reference VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  valid_until DATETIME(3) NOT NULL,
  revoked_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_dmt_current_evidence (beneficiary_id, payer_id, recipient_id, destination_fingerprint, valid_until),
  CONSTRAINT fk_dmt_evidence_destination FOREIGN KEY (beneficiary_id, payer_id, recipient_id)
    REFERENCES payout_beneficiaries(id, user_id, recipient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE dmt_account_verification_quotes (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  beneficiary_id BIGINT UNSIGNED NOT NULL,
  recipient_id BIGINT UNSIGNED NOT NULL,
  fee_payer_id BIGINT UNSIGNED NOT NULL,
  destination_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  scheme_id BIGINT UNSIGNED NOT NULL,
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  snapshot JSON NOT NULL,
  fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_dmt_verification_quote_owner (id, user_id, beneficiary_id, destination_fingerprint),
  KEY idx_dmt_verification_destination_quotes (user_id, beneficiary_id, destination_fingerprint, expires_at),
  CONSTRAINT fk_dmt_verification_beneficiary FOREIGN KEY (beneficiary_id, user_id, recipient_id)
    REFERENCES payout_beneficiaries(id, user_id, recipient_id),
  CONSTRAINT chk_dmt_verification_fee_payer CHECK (fee_payer_id = user_id),
  CONSTRAINT fk_dmt_verification_scheme_version FOREIGN KEY (scheme_id, scheme_version_id) REFERENCES scheme_versions(scheme_id, id),
  CONSTRAINT chk_dmt_verification_quote_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER dmt_verification_quotes_no_update BEFORE UPDATE ON dmt_account_verification_quotes FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account verification quotes are immutable';
CREATE TRIGGER dmt_verification_quotes_no_delete BEFORE DELETE ON dmt_account_verification_quotes FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Account verification quotes are immutable';

CREATE TABLE dmt_account_verification_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  quote_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  beneficiary_id BIGINT UNSIGNED NOT NULL,
  destination_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  status ENUM('BLOCKED') NOT NULL DEFAULT 'BLOCKED',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_dmt_verification_quote_use (quote_id),
  UNIQUE KEY uq_dmt_verification_destination_use (user_id, beneficiary_id, destination_fingerprint),
  UNIQUE KEY uq_dmt_verification_idempotency (user_id, idempotency_key),
  CONSTRAINT fk_dmt_verification_attempt_owner FOREIGN KEY (quote_id, user_id, beneficiary_id, destination_fingerprint)
    REFERENCES dmt_account_verification_quotes(id, user_id, beneficiary_id, destination_fingerprint)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER dmt_verification_attempts_no_update BEFORE UPDATE ON dmt_account_verification_attempts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Blocked account verification attempts are immutable';
CREATE TRIGGER dmt_verification_attempts_no_delete BEFORE DELETE ON dmt_account_verification_attempts FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Blocked account verification attempts are immutable';
