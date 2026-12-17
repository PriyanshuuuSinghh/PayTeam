-- BBPS is a wallet-funded bill payment, not a Pay-in gateway transaction.
-- The order and debit are committed atomically BEFORE the provider call.
CREATE TABLE bbps_orders (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  request_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  enquiry_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  fetch_reference_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  card_binding CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  opcode VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  scheme_id BIGINT UNSIGNED NOT NULL,
  scheme_version_id BIGINT UNSIGNED NOT NULL,
  operator_id BIGINT UNSIGNED NOT NULL,
  bill_paise BIGINT UNSIGNED NOT NULL,
  charge_paise BIGINT UNSIGNED NOT NULL,
  payable_paise BIGINT UNSIGNED NOT NULL,
  provider_fee_paise BIGINT UNSIGNED NOT NULL,
  coins_earned DECIMAL(38,6) NOT NULL,
  status ENUM('PENDING','SUCCESS') NOT NULL DEFAULT 'PENDING',
  active_card_binding CHAR(64) CHARACTER SET ascii COLLATE ascii_bin
    GENERATED ALWAYS AS (CASE WHEN status='PENDING' THEN card_binding ELSE NULL END) STORED,
  provider_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  provider_operator_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  next_status_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at DATETIME(3) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_bbps_order_owner (id,user_id),
  UNIQUE KEY uq_bbps_request (request_id),
  UNIQUE KEY uq_bbps_user_key (user_id,idempotency_key),
  UNIQUE KEY uq_bbps_user_enquiry (user_id,enquiry_id),
  UNIQUE KEY uq_bbps_fetch_reference (fetch_reference_hash),
  UNIQUE KEY uq_bbps_active_card (user_id,active_card_binding),
  UNIQUE KEY uq_bbps_provider_reference (provider_reference),
  KEY idx_bbps_user_created (user_id,created_at,id),
  KEY idx_bbps_status_due (status,next_status_at,id),
  CONSTRAINT fk_bbps_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_bbps_scheme_version FOREIGN KEY (scheme_id,scheme_version_id)
    REFERENCES scheme_versions(scheme_id,id),
  CONSTRAINT fk_bbps_operator FOREIGN KEY (operator_id) REFERENCES operators(id),
  CONSTRAINT chk_bbps_money CHECK (bill_paise > 0 AND payable_paise=bill_paise+charge_paise
    AND payable_paise<=999999999999999999 AND coins_earned>=0),
  CONSTRAINT chk_bbps_completion CHECK (
    (status='PENDING' AND completed_at IS NULL AND provider_reference IS NULL AND provider_operator_reference IS NULL)
    OR (status='SUCCESS' AND completed_at IS NOT NULL AND provider_reference IS NOT NULL AND provider_operator_reference IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
