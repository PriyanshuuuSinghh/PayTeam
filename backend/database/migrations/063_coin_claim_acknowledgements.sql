-- A claim acknowledges an existing automatic credit. Never write a second credit.
-- Apply only after 062_bbps2_catalogue.sql when integrating the feature branches.
ALTER TABLE coin_ledger_entries
  ADD UNIQUE KEY uq_coin_ledger_owner (id, user_id);

CREATE TABLE coin_claim_acknowledgements (
  ledger_entry_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  claimed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (ledger_entry_id),
  UNIQUE KEY uq_coin_claim_user_key (user_id, idempotency_key),
  CONSTRAINT fk_coin_claim_ledger_owner FOREIGN KEY (ledger_entry_id, user_id)
    REFERENCES coin_ledger_entries (id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
