-- Store the scheme/operator Coins multiplier separately from charges and rewards.
-- Payment Coins are a decimal quantity and remain separate from integer reward points.

ALTER TABLE scheme_operator_pricing
  ADD COLUMN coins_multiplier DECIMAL(18,4) NOT NULL DEFAULT 0.0000 AFTER instant_charge,
  ADD CONSTRAINT chk_scheme_operator_coins_nonnegative CHECK (coins_multiplier >= 0);

ALTER TABLE payment_transactions
  ADD COLUMN coins_earned DECIMAL(38,6) NOT NULL DEFAULT 0.000000 AFTER reward_points,
  ADD CONSTRAINT chk_payment_coins_earned_nonnegative CHECK (coins_earned >= 0);

CREATE TABLE coin_ledger_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NOT NULL,
  entry_type ENUM('CREDIT', 'REVERSAL', 'ADJUSTMENT') NOT NULL,
  coins DECIMAL(38,6) NOT NULL,
  related_entry_id BIGINT UNSIGNED DEFAULT NULL,
  idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reason VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_coin_ledger_idempotency (idempotency_key),
  UNIQUE KEY uq_coin_ledger_payment_entry_type (payment_id, entry_type),
  KEY idx_coin_ledger_user_created (user_id, created_at DESC, id DESC),
  CONSTRAINT fk_coin_ledger_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_coin_ledger_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id),
  CONSTRAINT fk_coin_ledger_related FOREIGN KEY (related_entry_id) REFERENCES coin_ledger_entries(id),
  CONSTRAINT chk_coin_ledger_coins CHECK (coins > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TRIGGER coin_ledger_entries_no_update BEFORE UPDATE ON coin_ledger_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Coin ledger entries are append-only';
CREATE TRIGGER coin_ledger_entries_no_delete BEFORE DELETE ON coin_ledger_entries FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Coin ledger entries are append-only';
