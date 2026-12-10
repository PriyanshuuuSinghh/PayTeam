-- One claim per customer request key across funded and development DMT paths.
-- Existing payouts remain in their original tables; new writes also check
-- those tables before claiming a key so an older key cannot be reused.
CREATE TABLE dmt_payout_request_claims (
  user_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  quote_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  funding_mode ENUM('WALLET','DEVELOPMENT_TEST') NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id,idempotency_key),
  CONSTRAINT fk_dmt_request_claim_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
