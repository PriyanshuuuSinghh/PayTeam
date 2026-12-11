-- Development-only provider tests. These records never debit or credit a PayTeam
-- wallet and must not be represented as funded production payouts.
CREATE TABLE dmt_dev_unfunded_payouts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  beneficiary_id BIGINT UNSIGNED NOT NULL,
  quote_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  quote_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  fee_paise BIGINT UNSIGNED NOT NULL,
  command_ciphertext VARBINARY(2048) DEFAULT NULL,
  status ENUM('PENDING','UNKNOWN','SUCCESS','FAILED') NOT NULL DEFAULT 'PENDING',
  dispatch_state ENUM('READY','SUBMITTING','WAITING','CLOSED') NOT NULL DEFAULT 'READY',
  reconciliation_required TINYINT(1) NOT NULL DEFAULT 0,
  provider_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  utr VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  evidence_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_dmt_dev_owner (id,user_id),
  UNIQUE KEY uq_dmt_dev_request (request_id),
  UNIQUE KEY uq_dmt_dev_quote (quote_id),
  UNIQUE KEY uq_dmt_dev_idempotency (user_id,idempotency_key),
  KEY idx_dmt_dev_daily (user_id,created_at),
  CONSTRAINT fk_dmt_dev_bank FOREIGN KEY (beneficiary_id,user_id) REFERENCES payout_beneficiaries (id,user_id),
  CONSTRAINT fk_dmt_dev_quote FOREIGN KEY (quote_id,user_id,beneficiary_id) REFERENCES payout_quotes (id,user_id,beneficiary_id),
  CONSTRAINT chk_dmt_dev_amount CHECK (amount_paise > 0 AND fee_paise < 1000000000000000000),
  CONSTRAINT chk_dmt_dev_state CHECK (reconciliation_required IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE dmt_dev_unfunded_payout_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payout_id BIGINT UNSIGNED NOT NULL,
  actor_user_id BIGINT UNSIGNED DEFAULT NULL,
  previous_status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  new_status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  evidence_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_dmt_dev_event_payout (payout_id,id),
  CONSTRAINT fk_dmt_dev_event_payout FOREIGN KEY (payout_id) REFERENCES dmt_dev_unfunded_payouts (id),
  CONSTRAINT fk_dmt_dev_event_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
