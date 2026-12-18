-- Keep one and only one financial source for each Coins ledger credit.
ALTER TABLE coin_ledger_entries
  MODIFY COLUMN payment_id BIGINT UNSIGNED DEFAULT NULL,
  ADD COLUMN bbps_order_id BIGINT UNSIGNED DEFAULT NULL,
  ADD UNIQUE KEY uq_coin_ledger_bbps_entry (bbps_order_id,entry_type),
  ADD CONSTRAINT fk_coin_ledger_bbps_owner FOREIGN KEY (bbps_order_id,user_id)
    REFERENCES bbps_orders(id,user_id),
  ADD CONSTRAINT chk_coin_ledger_source CHECK ((payment_id IS NULL) <> (bbps_order_id IS NULL));
