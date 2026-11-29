-- PayTeam Add Money groundwork. This migration only extends the PayTeam schema;
-- it does not create a second wallet balance table or move existing balances.
-- Gateway activation and callback authentication remain disabled by default.

CREATE TABLE payment_gateway_configs (
  gateway_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  classification ENUM('SILVER', 'PREMIUM') NOT NULL,
  endpoint_suffix VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  credential_env_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  callback_auth_confirmed TINYINT(1) NOT NULL DEFAULT 0,
  checkout_host_allowlist JSON DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (gateway_code),
  CONSTRAINT chk_payment_gateway_enabled CHECK (enabled IN (0, 1)),
  CONSTRAINT chk_payment_gateway_callback_auth CHECK (callback_auth_confirmed IN (0, 1)),
  CONSTRAINT chk_payment_gateway_endpoint CHECK (gateway_code <> 'SILVER_PG_5' OR endpoint_suffix IS NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO payment_gateway_configs (gateway_code, classification, endpoint_suffix, credential_env_key, enabled, callback_auth_confirmed) VALUES
  ('SILVER_PG_1', 'SILVER', 'nixa-silver-1', 'NIXASOFT_SILVER_PG_1_API_TOKEN', 0, 0),
  ('SILVER_PG_2', 'SILVER', 'nixa-silver-2', 'NIXASOFT_SILVER_PG_2_API_TOKEN', 0, 0),
  ('SILVER_PG_3', 'SILVER', 'nixa-silver-3', 'NIXASOFT_SILVER_PG_3_API_TOKEN', 0, 0),
  ('SILVER_PG_4', 'SILVER', 'nixa-silver-4', 'NIXASOFT_SILVER_PG_4_API_TOKEN', 0, 0),
  ('SILVER_PG_5', 'SILVER', NULL, 'NIXASOFT_SILVER_PG_5_API_TOKEN', 0, 0),
  ('PREMIUM_PG_1', 'PREMIUM', 'premium-pg-1', 'NIXASOFT_PREMIUM_PG_1_API_TOKEN', 0, 0),
  ('PREMIUM_PG_2', 'PREMIUM', 'premium-pg-2', 'NIXASOFT_PREMIUM_PG_2_API_TOKEN', 0, 0),
  ('PREMIUM_PG_3', 'PREMIUM', 'premium-pg-3', 'NIXASOFT_PREMIUM_PG3_API_TOKEN', 0, 0),
  ('PREMIUM_PG_4', 'PREMIUM', 'premium-pg-4', 'NIXASOFT_PREMIUM_PG_4_API_TOKEN', 0, 0);

CREATE TABLE scheme_gateway_eligibility (
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  service_code VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  gateway_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  eligible TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (scheme_version_id, service_code, gateway_code),
  KEY idx_scheme_gateway_eligibility_gateway (gateway_code, eligible),
  CONSTRAINT fk_scheme_gateway_eligibility_version FOREIGN KEY (scheme_version_id) REFERENCES scheme_versions(id),
  CONSTRAINT fk_scheme_gateway_eligibility_gateway FOREIGN KEY (gateway_code) REFERENCES payment_gateway_configs(gateway_code),
  CONSTRAINT chk_scheme_gateway_eligibility CHECK (eligible IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payment_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  scheme_id BIGINT UNSIGNED NOT NULL,
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  gateway_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  requested_amount_paise BIGINT UNSIGNED NOT NULL,
  payable_amount_paise BIGINT UNSIGNED NOT NULL,
  wallet_credit_paise BIGINT UNSIGNED NOT NULL,
  cashback_paise BIGINT UNSIGNED NOT NULL DEFAULT 0,
  reward_points BIGINT UNSIGNED NOT NULL DEFAULT 0,
  currency CHAR(3) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'INR',
  status ENUM('INITIATED', 'PENDING', 'SUCCESS', 'FAILED', 'REVERSED') NOT NULL DEFAULT 'INITIATED',
  provider_request_id VARCHAR(128) DEFAULT NULL,
  provider_order_id VARCHAR(255) DEFAULT NULL,
  gateway_order_id VARCHAR(255) DEFAULT NULL,
  payment_link TEXT DEFAULT NULL,
  utr VARCHAR(255) DEFAULT NULL,
  payment_method VARCHAR(80) DEFAULT NULL,
  charge_snapshot JSON NOT NULL,
  calculation_snapshot JSON NOT NULL,
  provider_response JSON DEFAULT NULL,
  failure_reason VARCHAR(500) DEFAULT NULL,
  reconciliation_required TINYINT(1) NOT NULL DEFAULT 0,
  initiated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  pending_at DATETIME(3) DEFAULT NULL,
  completed_at DATETIME(3) DEFAULT NULL,
  reversed_at DATETIME(3) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_request_id (request_id),
  UNIQUE KEY uq_payment_user_idempotency (user_id, idempotency_key),
  UNIQUE KEY uq_payment_provider_order (gateway_code, provider_order_id),
  UNIQUE KEY uq_payment_gateway_order (gateway_code, gateway_order_id),
  KEY idx_payment_user_created (user_id, created_at DESC, id DESC),
  KEY idx_payment_status_created (status, created_at),
  CONSTRAINT fk_payment_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_payment_scheme_version FOREIGN KEY (scheme_id, scheme_version_id) REFERENCES scheme_versions(scheme_id, id),
  CONSTRAINT fk_payment_gateway FOREIGN KEY (gateway_code) REFERENCES payment_gateway_configs(gateway_code),
  CONSTRAINT chk_payment_amounts CHECK (requested_amount_paise > 0 AND payable_amount_paise > 0),
  CONSTRAINT chk_payment_reconciliation CHECK (reconciliation_required IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE payment_state_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id BIGINT UNSIGNED NOT NULL,
  previous_state VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  new_state VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reason VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  metadata JSON DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_payment_state_events_payment (payment_id, id),
  CONSTRAINT fk_payment_state_event_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER payment_state_events_no_update BEFORE UPDATE ON payment_state_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payment state events are append-only';
CREATE TRIGGER payment_state_events_no_delete BEFORE DELETE ON payment_state_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payment state events are append-only';

CREATE TABLE payment_callback_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id BIGINT UNSIGNED DEFAULT NULL,
  gateway_code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  authentication_verified TINYINT(1) NOT NULL DEFAULT 0,
  processing_status ENUM('RECEIVED', 'REJECTED_AUTH', 'REJECTED_PAYLOAD', 'UNMATCHED', 'PROCESSED', 'DUPLICATE') NOT NULL,
  provider_request_id VARCHAR(128) DEFAULT NULL,
  provider_order_id VARCHAR(255) DEFAULT NULL,
  payload JSON NOT NULL,
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  processed_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_callback_fingerprint (gateway_code, event_fingerprint),
  KEY idx_payment_callback_request (gateway_code, provider_request_id),
  KEY idx_payment_callback_order (gateway_code, provider_order_id),
  CONSTRAINT fk_payment_callback_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id),
  CONSTRAINT fk_payment_callback_gateway FOREIGN KEY (gateway_code) REFERENCES payment_gateway_configs(gateway_code),
  CONSTRAINT chk_payment_callback_auth CHECK (authentication_verified IN (0, 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER payment_callback_events_no_update BEFORE UPDATE ON payment_callback_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payment callback events are append-only';
CREATE TRIGGER payment_callback_events_no_delete BEFORE DELETE ON payment_callback_events FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payment callback events are append-only';

CREATE TABLE wallet_ledger_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  wallet_balance_type ENUM('MAIN') NOT NULL,
  entry_type ENUM('CREDIT', 'DEBIT', 'CASHBACK', 'REVERSAL', 'ADJUSTMENT') NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  balance_before DECIMAL(18,2) NOT NULL,
  balance_after DECIMAL(18,2) NOT NULL,
  payment_id BIGINT UNSIGNED NOT NULL,
  related_entry_id BIGINT UNSIGNED DEFAULT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reason VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  provider_reference VARCHAR(255) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_wallet_ledger_idempotency (idempotency_key),
  KEY idx_wallet_ledger_user_created (user_id, created_at DESC, id DESC),
  KEY idx_wallet_ledger_payment (payment_id, id),
  CONSTRAINT fk_wallet_ledger_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_wallet_ledger_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id),
  CONSTRAINT fk_wallet_ledger_related FOREIGN KEY (related_entry_id) REFERENCES wallet_ledger_entries(id),
  CONSTRAINT chk_wallet_ledger_amount CHECK (amount > 0),
  CONSTRAINT chk_wallet_ledger_delta CHECK (
    (entry_type IN ('CREDIT', 'CASHBACK') AND balance_after = balance_before + amount)
    OR (entry_type IN ('DEBIT', 'REVERSAL') AND balance_after = balance_before - amount)
    OR (entry_type = 'ADJUSTMENT')
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER wallet_ledger_entries_no_update BEFORE UPDATE ON wallet_ledger_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Wallet ledger entries are append-only';
CREATE TRIGGER wallet_ledger_entries_no_delete BEFORE DELETE ON wallet_ledger_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Wallet ledger entries are append-only';

CREATE TABLE reward_ledger_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NOT NULL,
  entry_type ENUM('CREDIT', 'REVERSAL', 'ADJUSTMENT') NOT NULL,
  points BIGINT UNSIGNED NOT NULL,
  related_entry_id BIGINT UNSIGNED DEFAULT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reason VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_reward_ledger_idempotency (idempotency_key),
  KEY idx_reward_ledger_user_created (user_id, created_at DESC, id DESC),
  CONSTRAINT fk_reward_ledger_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_reward_ledger_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id),
  CONSTRAINT fk_reward_ledger_related FOREIGN KEY (related_entry_id) REFERENCES reward_ledger_entries(id),
  CONSTRAINT chk_reward_ledger_points CHECK (points > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER reward_ledger_entries_no_update BEFORE UPDATE ON reward_ledger_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reward ledger entries are append-only';
CREATE TRIGGER reward_ledger_entries_no_delete BEFORE DELETE ON reward_ledger_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reward ledger entries are append-only';
