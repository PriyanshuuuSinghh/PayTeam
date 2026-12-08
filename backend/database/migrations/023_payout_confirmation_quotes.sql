CREATE TABLE payout_quotes (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  beneficiary_id BIGINT UNSIGNED NOT NULL,
  scheme_id BIGINT UNSIGNED NOT NULL,
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  snapshot JSON NOT NULL,
  fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payout_quote_owner (id, user_id, beneficiary_id),
  CONSTRAINT fk_payout_quote_beneficiary FOREIGN KEY (beneficiary_id, user_id) REFERENCES payout_beneficiaries(id, user_id),
  CONSTRAINT fk_payout_quote_scheme_version FOREIGN KEY (scheme_id, scheme_version_id) REFERENCES scheme_versions(scheme_id, id),
  CONSTRAINT chk_payout_quote_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER payout_quotes_no_update BEFORE UPDATE ON payout_quotes FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payout quotes are immutable';
CREATE TRIGGER payout_quotes_no_delete BEFORE DELETE ON payout_quotes FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payout quotes are immutable';

-- Legacy payouts have no quote. Retain their original accounting semantics.
ALTER TABLE payouts
  ADD COLUMN quote_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  ADD COLUMN total_debit_paise BIGINT UNSIGNED DEFAULT NULL,
  ADD UNIQUE KEY uq_payout_quote_consumption (quote_id),
  ADD KEY idx_payout_owner_created (user_id, created_at),
  ADD CONSTRAINT fk_payout_quote_owner FOREIGN KEY (quote_id, user_id, beneficiary_id) REFERENCES payout_quotes(id, user_id, beneficiary_id),
  ADD CONSTRAINT chk_payout_quote_debit CHECK (
    (quote_id IS NULL AND total_debit_paise IS NULL) OR
    (quote_id IS NOT NULL AND total_debit_paise IS NOT NULL AND total_debit_paise BETWEEN 1 AND 999999999999999999)
  );

CREATE TRIGGER payouts_require_quote BEFORE INSERT ON payouts FOR EACH ROW
BEGIN
  IF NEW.quote_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM payout_quotes q WHERE q.id = NEW.quote_id AND q.user_id = NEW.user_id
      AND q.beneficiary_id = NEW.beneficiary_id AND q.expires_at > UTC_TIMESTAMP(3)
      AND JSON_UNQUOTE(JSON_EXTRACT(q.snapshot, '$.principalPaise')) = CAST(NEW.amount_paise AS CHAR)
      AND JSON_UNQUOTE(JSON_EXTRACT(q.snapshot, '$.totalDebitPaise')) = CAST(NEW.total_debit_paise AS CHAR)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'New payouts require a matching live quote';
  END IF;
END;

CREATE TRIGGER payouts_guard_confirmation BEFORE UPDATE ON payouts FOR EACH ROW
BEGIN
  IF NOT (NEW.quote_id <=> OLD.quote_id) OR NOT (NEW.total_debit_paise <=> OLD.total_debit_paise)
     OR NEW.amount_paise <> OLD.amount_paise OR NEW.currency <> OLD.currency
     OR NEW.user_id <> OLD.user_id OR NEW.beneficiary_id <> OLD.beneficiary_id
     OR NEW.request_id <> OLD.request_id OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.idempotency_payload_hash <> OLD.idempotency_payload_hash OR NEW.created_at <> OLD.created_at
     OR NOT (NEW.beneficiary_gateway <=> OLD.beneficiary_gateway)
     OR NOT (NEW.beneficiary_masked_reference <=> OLD.beneficiary_masked_reference)
     OR NOT (NEW.beneficiary_verification_status <=> OLD.beneficiary_verification_status) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payout confirmation is immutable';
  END IF;
END;
