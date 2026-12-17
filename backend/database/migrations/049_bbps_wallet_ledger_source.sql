-- Existing rows retain their original source and append-only protections.
ALTER TABLE wallet_ledger_entries
  ADD COLUMN bbps_order_id BIGINT UNSIGNED DEFAULT NULL,
  ADD UNIQUE KEY uq_wallet_bbps_entry (bbps_order_id,entry_type),
  ADD CONSTRAINT fk_wallet_ledger_bbps_owner FOREIGN KEY (bbps_order_id,user_id)
    REFERENCES bbps_orders(id,user_id),
  DROP CHECK chk_wallet_ledger_source,
  ADD CONSTRAINT chk_wallet_ledger_source CHECK (
    (payment_id IS NOT NULL)+(payout_id IS NOT NULL)+(verification_attempt_id IS NOT NULL)+(bbps_order_id IS NOT NULL)=1);
