-- Payouts have a separate lifecycle from gateway-funded Add Money payments.
CREATE TABLE payout_beneficiaries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  gateway VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  provider_beneficiary_reference VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
  display_name VARCHAR(120) DEFAULT NULL,
  masked_account_reference VARCHAR(80) DEFAULT NULL,
  verification_status ENUM('NOT_VERIFIED', 'PENDING', 'VERIFIED', 'FAILED', 'UNKNOWN') NOT NULL DEFAULT 'NOT_VERIFIED',
  status ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_payout_beneficiary_owner (id, user_id),
  UNIQUE KEY uq_payout_beneficiary_reference (user_id, gateway, provider_beneficiary_reference),
  CONSTRAINT fk_payout_beneficiary_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payouts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  beneficiary_id BIGINT UNSIGNED NOT NULL,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
  status ENUM('PENDING', 'UNKNOWN', 'SUCCESS', 'FAILED') NOT NULL DEFAULT 'PENDING',
  reconciliation_required TINYINT(1) NOT NULL DEFAULT 0,
  provider_reference VARCHAR(255) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_payout_owner (id, user_id),
  UNIQUE KEY uq_payout_request_id (request_id),
  UNIQUE KEY uq_payout_user_idempotency (user_id, idempotency_key),
  CONSTRAINT fk_payout_beneficiary_owner FOREIGN KEY (beneficiary_id, user_id) REFERENCES payout_beneficiaries(id, user_id),
  CONSTRAINT chk_payout_amount CHECK (amount_paise BETWEEN 1 AND 999999999999999999 AND currency = 'INR'),
  CONSTRAINT chk_payout_reconciliation CHECK (
    reconciliation_required IN (0, 1) AND (status NOT IN ('UNKNOWN', 'FAILED') OR reconciliation_required = 1)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE wallet_ledger_entries
  MODIFY COLUMN payment_id BIGINT UNSIGNED DEFAULT NULL,
  ADD COLUMN payout_id BIGINT UNSIGNED DEFAULT NULL AFTER payment_id,
  ADD CONSTRAINT fk_wallet_ledger_payout_owner FOREIGN KEY (payout_id, user_id) REFERENCES payouts(id, user_id),
  ADD CONSTRAINT chk_wallet_ledger_source CHECK ((payment_id IS NULL) <> (payout_id IS NULL));
